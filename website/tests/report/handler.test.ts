import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { DEADLINE_MS, MAX_BODY_BYTES } from '../../src/lib/report/handler.ts';
import { referenceOf } from '../../src/lib/report/issue.ts';
import {
  breakingStream,
  bytesOf,
  environment,
  fakeGithub,
  fakeIssue,
  HOUR,
  NOW,
  payload,
  post,
  PRIVATE_REPOSITORY,
  privateKey,
  publicKey,
  reports,
  send,
} from './helpers.ts';
import type { Answer, Endpoint, FakeGithub, Trouble } from './helpers.ts';

const created = (github: FakeGithub) => github.calls.filter((call) => call.endpoint === 'create');

function assertClosed(answer: Answer) {
  assert.equal(answer.status, 503);
  assert.deepEqual(answer.json, { error: 'closed' });
}

test('a body as the app builds it is filed', async () => {
  const body = bytesOf(
    '{"schema":1,"kind":"problem","area":"blogs","text":"\u5199\u771f\u304c\u898b\u3048\u307e\u305b\u3093 \u{1F338}\\n```\\n@name","contact":"fan@mail.example",' +
      '"app":{"version":"0.5.3","sdk":"0.5.1"},"os":{"name":"Windows","release":"11"},"locale":"ja"}',
  );
  const github = fakeGithub();
  const answer = await send(post(body), github);

  const reference = referenceOf(body);
  assert.equal(answer.status, 201);
  assert.deepEqual(answer.json, { ref: reference });
  assert.deepEqual(
    github.calls.map((call) => call.endpoint),
    ['token', 'list', 'create'],
  );
  const { body: issue, url } = created(github)[0];
  assert.equal(url.href, 'https://api.github.com/repos/example-owner/example-reports/issues');
  assert.deepEqual(Object.keys(issue).sort(), ['body', 'labels', 'title']);
  assert.equal(issue.title, `[${reference}] problem / blogs / v0.5.3`);
  assert.deepEqual(issue.labels, ['report', 'kind:problem', 'area:blogs', 'v0.5.3', 'lang:ja', 'has-contact']);
  assert.ok(
    issue.body.includes(
      '\n\n    \u5199\u771f\u304c\u898b\u3048\u307e\u305b\u3093 \u{1F338}\n    ```\n    @name\n\n### Contact\n\n    fan@mail.example\n',
    ),
  );
  assert.deepEqual(answer.log, {
    event: 'report_received',
    outcome: 'filed',
    status: 201,
    github_status: 201,
    step: 'create',
    bytes: body.byteLength,
    ms: 0,
  });
  assert.equal(answer.lines.length, 1);
});

test('without a contact there is no contact label and no contact part', async () => {
  const github = fakeGithub();
  assert.equal((await send(post(payload()), github)).status, 201);
  const issue = created(github)[0].body;
  assert.ok(!issue.labels.includes('has-contact'));
  assert.ok(!issue.body.includes('### Contact'));
});

test('4,000 emoji fit under the byte limit and are filed', async () => {
  assert.equal((await send(post(payload({ text: '\u{1F338}'.repeat(4000) })))).status, 201);
});

test('the limits have the agreed values', () => {
  assert.equal(MAX_BODY_BYTES, 49_152);
  assert.equal(DEADLINE_MS, 8_000);
});

test('what breaks a rule is refused before any outside call', async () => {
  const json = JSON.stringify(payload());
  const padded = (size: number) => json.padEnd(size, ' ');
  const cases: Array<[string, Request, number, string, string]> = [
    ['a key too many', post(payload({ extra: 1 })), 400, 'invalid', 'shape'],
    ['not JSON', post('hello'), 400, 'invalid', 'json'],
    ['an empty body', post(''), 400, 'invalid', 'json'],
    ['another user agent', post(json, { 'User-Agent': 'curl/8 SakaDesk/1' }), 400, 'invalid', 'user_agent'],
    ['one byte over', post(padded(MAX_BODY_BYTES + 1)), 413, 'too_large', 'size'],
    ['over, declared small', post(padded(MAX_BODY_BYTES + 1), { 'Content-Length': '10' }), 413, 'too_large', 'size'],
    ['small, declared over', post(json, { 'Content-Length': '49153' }), 413, 'too_large', 'size'],
    ['text/plain', post(json, { 'Content-Type': 'text/plain' }), 415, 'media_type', 'media_type'],
    ['a lookalike', post(json, { 'Content-Type': 'application/jsonp' }), 415, 'media_type', 'media_type'],
    ['another charset', post(json, { 'Content-Type': 'application/json; charset=big5' }), 415, 'media_type', 'media_type'],
  ];
  for (const [name, request, status, error, step] of cases) {
    const github = fakeGithub();
    const answer = await send(request, github);
    assert.equal(answer.status, status, name);
    assert.deepEqual(answer.json, { error }, name);
    assert.equal(answer.log.step, step, name);
    assert.equal(answer.log.outcome, 'refused', name);
    assert.equal(github.calls.length, 0, name);
  }
});

test('a body of exactly the limit is read, whatever the declared size', async () => {
  const body = JSON.stringify(payload()).padEnd(MAX_BODY_BYTES, ' ');
  assert.equal((await send(post(body))).status, 201);
  assert.equal((await send(post(body, { 'Content-Length': 'nonsense' }))).status, 201);
});

test('reading stops soon after the limit', async () => {
  let pulls = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new Uint8Array(16_384));
    },
  });
  const request = new Request('https://receiver.example/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SakaDesk/0.5.3' },
    body: endless,
    duplex: 'half',
  } as RequestInit);
  assert.equal((await send(request)).status, 413);
  assert.ok(pulls < 10, `${pulls} chunks were read`);
});

test('application/json is accepted with and without a charset', async () => {
  for (const type of ['application/json', 'Application/JSON;charset="UTF-8"', 'application/json ; charset=utf-8']) {
    assert.equal((await send(post(payload(), { 'Content-Type': type }))).status, 201, type);
  }
});

test('every other method is refused with Allow', async () => {
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const github = fakeGithub();
    const answer = await send(new Request('https://receiver.example/api/report', { method }), github);
    assert.equal(answer.status, 405, method);
    assert.deepEqual(answer.json, { error: 'method' }, method);
    assert.equal(answer.headers.get('allow'), 'POST', method);
    assert.equal(github.calls.length, 0, method);
  }
});

test('every answer has the fixed headers and no CORS header', async () => {
  const answers = [
    await send(post(payload())),
    await send(post('x')),
    await send(post(payload()), fakeGithub(), {}),
    await send(new Request('https://receiver.example/', { method: 'OPTIONS', headers: { Origin: 'https://x.example' } })),
  ];
  for (const { headers } of answers) {
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(
      [...headers.keys()].filter((name) => name.startsWith('access-control')),
      [],
    );
  }
});

test('without a usable configuration it is closed and calls nobody', async () => {
  const environments = [
    {},
    ...Object.keys(environment()).map((name) => environment({ [name]: undefined })),
    environment({ REPORT_GITHUB_APP_PRIVATE_KEY: 'broken' }),
  ];
  for (const env of environments) {
    const github = fakeGithub();
    const answer = await send(post(payload()), github, env);
    assertClosed(answer);
    assert.equal(answer.log.outcome, 'not_configured');
    assert.equal(answer.log.step, 'config');
    assert.equal(github.calls.length, 0);
  }
});

test('the App signs a short-lived token and asks for one repository and issues only', async () => {
  const github = fakeGithub();
  const escaped = privateKey.replaceAll('\n', '\\n');
  await send(post(payload()), github, environment({ REPORT_GITHUB_APP_PRIVATE_KEY: escaped }));

  const [token, list, create] = github.calls;
  assert.equal(token.method, 'POST');
  assert.equal(token.url.href, 'https://api.github.com/app/installations/64738291/access_tokens');
  assert.deepEqual(token.body, { repositories: ['example-reports'], permissions: { issues: 'write' } });

  const [scheme, jwt] = token.headers.get('authorization')!.split(' ');
  assert.equal(scheme, 'Bearer');
  const [header, claims, signature] = jwt.split('.');
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf-8'));
  assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(decode(claims), { iat: NOW / 1000 - 60, exp: NOW / 1000 + 540, iss: '918273' });
  assert.ok(
    verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url')),
  );

  assert.equal(list.headers.get('authorization'), 'Bearer installation-token');
  assert.equal(create.headers.get('authorization'), 'Bearer installation-token');
  // A redirect would carry the token to another address.
  for (const call of github.calls) assert.equal(call.redirect, 'manual');
});

test('the same bytes twice are answered twice and filed once', async () => {
  const github = fakeGithub();
  const first = await send(post(payload()), github);
  const second = await send(post(payload()), github);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.deepEqual(second.json, first.json);
  assert.equal(second.log.outcome, 'repeat');
  assert.equal(created(github).length, 1);

  assert.equal((await send(post(payload({ text: 'Another.' })), github)).log.outcome, 'filed');
  assert.equal(created(github).length, 2);
});

test('a repeat is found when its issue is closed, and at the cap', async () => {
  const reference = referenceOf(bytesOf(payload()));
  const github = fakeGithub({
    issues: [...reports(59), fakeIssue(`[${reference}] problem / messages / v0.5.3`, { state: 'closed' })],
  });
  assert.equal((await send(post(payload()), github)).status, 201);
  assert.equal(created(github).length, 0);
});

test('at the daily cap nothing is filed', async () => {
  const cases: Array<[number, string | undefined, number]> = [
    [59, undefined, 201],
    [60, undefined, 503],
    [59, 'nonsense', 201],
    [60, 'nonsense', 503],
    [1, '2', 201],
    [2, '2', 503],
    [99, '100', 201],
    [100, '100', 503],
    [60, '101', 503],
  ];
  for (const [count, cap, status] of cases) {
    const github = fakeGithub({ issues: reports(count, { state: 'closed' }) });
    const answer = await send(post(payload()), github, environment({ REPORT_DAILY_CAP: cap }));
    assert.equal(answer.status, status, `${count} reports, cap ${cap}`);
    assert.equal(created(github).length, status === 201 ? 1 : 0);
    if (status === 503) assert.equal(answer.log.outcome, 'cap');
  }
});

test('the cap counts by creation time, not by the last update', async () => {
  const old = { created_at: new Date(NOW - 25 * HOUR).toISOString(), updated_at: new Date(NOW - HOUR).toISOString() };
  const github = fakeGithub({ issues: [...reports(150, old), ...reports(59)] });
  assert.equal((await send(post(payload()), github)).status, 201);
});

test('the cap counts issues without labels', async () => {
  const github = fakeGithub({ issues: reports(60, { labels: [] }) });
  const answer = await send(post(payload()), github);
  assertClosed(answer);
  assert.equal(answer.log.outcome, 'cap');
  assert.equal(created(github).length, 0);
});

test('unless the token answer names the one repository as private, nothing is listed or filed', async () => {
  const other = { full_name: 'example-owner/another', private: true };
  const cases: Record<string, unknown> = {
    public: [{ ...PRIVATE_REPOSITORY, private: false }],
    'the flag missing': [{ full_name: PRIVATE_REPOSITORY.full_name }],
    'the flag as a string': [{ ...PRIVATE_REPOSITORY, private: 'true' }],
    'another repository': [other],
    'the name missing': [{ private: true }],
    'two repositories': [PRIVATE_REPOSITORY, other],
    'no repository': [],
    'null in the list': [null],
    'no list': undefined,
  };
  for (const [name, repositories] of Object.entries(cases)) {
    const github = fakeGithub({ tokenAnswer: { repositories } });
    const answer = await send(post(payload({ contact: 'c' })), github);
    assertClosed(answer);
    assert.equal(answer.log.outcome, 'not_private', name);
    assert.equal(answer.log.step, 'token', name);
    assert.deepEqual(
      github.calls.map((call) => call.endpoint),
      ['token'],
      name,
    );
  }
});

test('the configured repository may be written in another letter case', async () => {
  const env = environment({ REPORT_GITHUB_REPO: 'Example-Owner/Example-Reports' });
  assert.equal((await send(post(payload()), fakeGithub(), env)).status, 201);
});

test('any GitHub trouble is closed, once, and the log names the step', async () => {
  const troubles: Array<[Trouble, string, number | null]> = [
    [301, 'github_refused', 301],
    [401, 'github_refused', 401],
    [403, 'github_refused', 403],
    [404, 'github_refused', 404],
    [422, 'github_refused', 422],
    [500, 'github_refused', 500],
    ['network', 'network', null],
    ['never', 'deadline', null],
  ];
  const steps: Endpoint[] = ['token', 'list', 'create'];
  for (const step of steps) {
    for (const [trouble, outcome, githubStatus] of troubles) {
      const name = `${step}: ${trouble}`;
      const github = fakeGithub({ trouble: { [step]: trouble } });
      const answer = await send(post(payload()), github, environment(), trouble === 'never' ? 100 : undefined);
      assertClosed(answer);
      assert.equal(answer.log.step, step, name);
      assert.equal(answer.log.outcome, outcome, name);
      assert.equal(answer.log.github_status, githubStatus, name);
      assert.deepEqual(
        github.calls.map((call) => call.endpoint),
        steps.slice(0, steps.indexOf(step) + 1),
        name,
      );
      if (trouble === 'never') assert.equal(github.calls.at(-1)?.signal?.aborted, true, name);
    }
  }
});

test('an answer from GitHub that cannot be used is closed', async () => {
  const cases: Array<[Endpoint, Trouble, string]> = [
    ['token', 'not_json', 'github_answer'],
    ['token', 'breaks', 'network'],
    ['token', 'empty_object', 'github_answer'],
    ['list', 'not_json', 'github_answer'],
    ['list', 'breaks', 'network'],
    ['list', 'empty_object', 'github_answer'],
  ];
  for (const [step, trouble, outcome] of cases) {
    const answer = await send(post(payload()), fakeGithub({ trouble: { [step]: trouble } }));
    assertClosed(answer);
    assert.equal(answer.log.outcome, outcome, `${step}: ${trouble}`);
  }
});

test('an issue whose labels were dropped is filed, and stops a second filing', async () => {
  const github = fakeGithub({ dropLabels: true });
  const first = await send(post(payload()), github);
  assert.equal(first.status, 201);
  assert.equal(first.log.outcome, 'filed');
  assert.deepEqual(github.issues[0].labels, []);

  const second = await send(post(payload()), github);
  assert.equal(second.status, 201);
  assert.deepEqual(second.json, first.json);
  assert.equal(second.log.outcome, 'repeat');
  assert.equal(created(github).length, 1);
});

test('an issue is filed once GitHub answers 201, whatever the answer holds', async () => {
  for (const trouble of ['not_json', 'breaks', 'empty_object'] as Trouble[]) {
    const answer = await send(post(payload()), fakeGithub({ trouble: { create: trouble } }));
    assert.equal(answer.status, 201, String(trouble));
    assert.equal(answer.log.outcome, 'filed', String(trouble));
  }
});

test('a request body that breaks midway is closed as unexpected, without the error in the log', async () => {
  const request = new Request('https://receiver.example/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SakaDesk/0.5.3' },
    body: breakingStream('{"schema":1,'),
    duplex: 'half',
  } as RequestInit);
  const github = fakeGithub();
  const answer = await send(request, github);
  assertClosed(answer);
  assert.equal(answer.log.outcome, 'unexpected');
  assert.equal(answer.log.step, 'size');
  assert.equal(answer.log.bytes, null);
  assert.doesNotMatch(answer.lines.join('\n'), /MARKERROR/);
  assert.equal(github.calls.length, 0);
});

/** A GitHub that takes `delayMs` for each answer and, like the real `fetch`, heeds the abort signal. */
function slowGithub(delayMs: number) {
  const github = fakeGithub();
  const started: string[] = [];
  const answer = (input: unknown, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init.signal!;
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      started.push(init.method === 'GET' ? 'list' : String(input).endsWith('/issues') ? 'create' : 'token');
      const timer = setTimeout(() => resolve(github.fetch(String(input), init)), delayMs);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
  return { github: { ...github, fetch: answer as typeof fetch }, started };
}

test('the deadline is one for all steps together', async () => {
  const { github, started } = slowGithub(120);
  const answer = await send(post(payload()), github, environment(), 200);
  assertClosed(answer);
  assert.equal(answer.log.outcome, 'deadline');
  assert.equal(answer.log.step, 'list');
  assert.deepEqual(started, ['token', 'list']);
});

test('after the deadline no request goes on', async () => {
  const { github, started } = slowGithub(120);
  assertClosed(await send(post(payload()), github, environment(), 200));
  await wait(400);
  assert.deepEqual(started, ['token', 'list']);
  // The list was cut off: only the token request got as far as its answer.
  assert.deepEqual(
    github.calls.map((call) => call.endpoint),
    ['token'],
  );
});

test('after the deadline no request starts', async () => {
  const { github, started } = slowGithub(0);
  let delivered = false;
  const lateToken = async (input: unknown, init?: RequestInit) => {
    const answer = await github.fetch(String(input), init);
    if (started.length > 1) return answer;
    const text = await answer.text();
    const late = new ReadableStream<Uint8Array>({
      async start(controller) {
        await wait(150);
        controller.enqueue(bytesOf(text));
        controller.close();
        delivered = true;
      },
    });
    return new Response(late, { status: 201 });
  };
  const answer = await send(post(payload()), { ...github, fetch: lateToken as typeof fetch }, environment(), 50);
  assertClosed(answer);
  assert.equal(answer.log.outcome, 'deadline');
  assert.equal(answer.log.step, 'token');
  await wait(300);
  assert.equal(delivered, true);
  assert.deepEqual(started, ['token']);
});

test('an answer that is not read is cancelled, and a cancel that fails changes nothing', async () => {
  const cases: Array<[Endpoint, number, number]> = [
    ['token', 401, 503],
    ['list', 500, 503],
    ['create', 422, 503],
    ['create', 201, 201],
  ];
  for (const [step, githubStatus, status] of cases) {
    const github = fakeGithub();
    let cancelled = 0;
    const watched = async (input: unknown, init?: RequestInit) => {
      const answer = await github.fetch(String(input), init);
      if (github.calls.at(-1)?.endpoint !== step) return answer;
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled += 1;
          throw new Error('cancel failed');
        },
      });
      return new Response(body, { status: githubStatus });
    };
    const answer = await send(post(payload()), { ...github, fetch: watched as typeof fetch });
    // Time for a rejection nobody handled to fail this test.
    await wait(5);
    assert.equal(answer.status, status, `${step}: ${githubStatus}`);
    assert.equal(cancelled, 1, `${step}: ${githubStatus}`);
  }
});

test('a body that never ends is ended by the deadline', async () => {
  const request = new Request('https://receiver.example/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SakaDesk/0.5.3' },
    body: new ReadableStream<Uint8Array>({}),
    duplex: 'half',
  } as RequestInit);
  const answer = await send(request, fakeGithub(), environment(), 50);
  assertClosed(answer);
  assert.equal(answer.log.outcome, 'deadline');
  assert.equal(answer.log.step, 'size');
});

test('nothing from the request or the configuration is in an answer or a log line', async () => {
  const marked = payload({
    text: 'MARKTEXT',
    contact: 'MARKCONTACT',
    app: { version: 'MARKVERSION', sdk: 'MARKSDK' },
    os: { name: 'MARKOS', release: 'MARKRELEASE' },
  });
  const headers = { 'User-Agent': 'SakaDesk/MARKAGENT', 'X-Forwarded-For': 'MARKADDRESS' };
  const secrets = [
    '918273',
    '64738291',
    'example-owner',
    'example-reports',
    'installation-token',
    'PRIVATE KEY',
    privateKey.split('\n')[1],
  ];
  const requests = [
    () => post(marked, headers),
    () => post({ ...marked, MARKKEY: 1 }, headers),
    () => post({ ...marked, kind: 'MARKKIND' }, headers),
    () => post('MARKBROKEN{', headers),
    () => post(marked, { ...headers, 'User-Agent': 'MARKAGENT' }),
    () => post(marked, { ...headers, 'Content-Type': 'MARK/TYPE' }),
    () => post(JSON.stringify(marked).padEnd(MAX_BODY_BYTES + 1, 'MARK'), headers),
  ];
  const troubles: Trouble[] = [403, 'network', 'not_json', 'breaks', 'empty_object'];
  const githubs = [
    () => fakeGithub(),
    () => fakeGithub({ issues: reports(60) }),
    ...(['token', 'list', 'create'] as Endpoint[]).flatMap((step) =>
      troubles.map((trouble) => () => fakeGithub({ trouble: { [step]: trouble } })),
    ),
  ];
  for (const env of [environment(), environment({ REPORT_GITHUB_REPO: 'example-owner/' }), {}]) {
    for (const request of requests) {
      for (const github of githubs) {
        const answer = await send(request(), github(), env);
        const lines = answer.lines.join('\n');
        for (const out of [answer.text, JSON.stringify([...answer.headers]), lines]) {
          assert.doesNotMatch(out, /MARK/);
          for (const secret of secrets) assert.ok(!out.includes(secret));
        }
        assert.doesNotMatch(lines, /R-[0-9A-Z]{6}/);
      }
    }
  }
});
