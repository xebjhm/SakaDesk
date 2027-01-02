/** A fake GitHub, a key pair made for the run, and one call through the handler. */

import { generateKeyPairSync } from 'node:crypto';
import type { Environment } from '../../src/lib/report/config.ts';
import { handleReport } from '../../src/lib/report/handler.ts';

export const NOW = Date.parse('2026-01-15T12:00:00Z');
export const HOUR = 60 * 60 * 1000;

const keyPair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});
export const publicKey = keyPair.publicKey;
export const privateKey = keyPair.privateKey;

export function environment(changes: Environment = {}): Environment {
  return {
    REPORT_GITHUB_APP_ID: '918273',
    REPORT_GITHUB_INSTALLATION_ID: '64738291',
    REPORT_GITHUB_REPO: 'example-owner/example-reports',
    REPORT_GITHUB_APP_PRIVATE_KEY: privateKey,
    ...changes,
  };
}

/** The object the app builds, in the app's key order. */
export function payload(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    kind: 'problem',
    area: 'messages',
    text: 'It stopped.',
    app: { version: '0.5.3', sdk: '0.5.1' },
    os: { name: 'Windows', release: '11' },
    locale: 'ja',
    ...changes,
  };
}

/** The attachment the app builds, in the app's key order. */
export function diagnostics(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    facts: {
      machine: { app_version: '0.5.3', ram_gb: 16, frozen: true, webview2_version: null },
      sync: {
        first_sync: { hinatazaka46: 'done' },
        queue: { running: null, waiting: 0 },
        services: {
          hinatazaka46: { state: 'idle', phase: null, completed: 3, total: 4, failed: 1, error_code: null },
        },
        free_gb: 12.5,
      },
    },
    errors: ['Traceback (most recent call last):\n  File "a.py", line 1\nValueError'],
    trail: ['sync_started', 'sync_finished'],
    crash: 'crash line one\ncrash line two',
    omitted: { errors: 0, trail: 0, crash_chars: 0 },
    ...changes,
  };
}

export function bytesOf(value: unknown): Buffer<ArrayBuffer> {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf-8');
}

export function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://receiver.example/api/report', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'User-Agent': 'SakaDesk/0.5.3',
      ...headers,
    },
    body: bytesOf(body),
  });
}

export type Endpoint = 'token' | 'list' | 'create';
export type Trouble = number | 'network' | 'never' | 'not_json' | 'breaks' | 'empty_object';

export interface FakeIssue {
  title: string;
  created_at: string;
  updated_at: string;
  state: 'open' | 'closed';
  labels: string[];
}

export interface GithubCall {
  endpoint: Endpoint;
  method: string;
  url: URL;
  headers: Headers;
  body: any;
  redirect: string | undefined;
  signal: AbortSignal | null | undefined;
}

/** What GitHub says about the repository the token is for. */
export const PRIVATE_REPOSITORY = { full_name: 'example-owner/example-reports', private: true };

export function fakeIssue(title: string, changes: Partial<FakeIssue> = {}): FakeIssue {
  const created = changes.created_at ?? new Date(NOW - HOUR).toISOString();
  return { title, created_at: created, updated_at: created, state: 'open', labels: ['report'], ...changes };
}

export function reports(count: number, changes: Partial<FakeIssue> = {}): FakeIssue[] {
  return Array.from({ length: count }, (_, index) => fakeIssue(`other report ${index}`, changes));
}

export interface FakeGithub {
  fetch: typeof fetch;
  calls: GithubCall[];
  issues: FakeIssue[];
}

/** Lists like GitHub does: by label, state and update time, sorted, cut to a page. */
function list(issues: FakeIssue[], query: URLSearchParams): FakeIssue[] {
  const state = query.get('state') ?? 'open';
  const key = query.get('sort') === 'updated' ? 'updated_at' : 'created_at';
  const sign = query.get('direction') === 'asc' ? 1 : -1;
  return issues
    .filter((issue) => state === 'all' || issue.state === state)
    .filter((issue) => !query.has('labels') || issue.labels.includes(query.get('labels')!))
    .filter((issue) => !query.has('since') || Date.parse(issue.updated_at) >= Date.parse(query.get('since')!))
    .sort((a, b) => sign * (Date.parse(a[key]) - Date.parse(b[key])))
    .slice(0, Number(query.get('per_page') ?? 30));
}

/** A stream that gives `start` and then fails. */
export function breakingStream(start: string): ReadableStream<Uint8Array> {
  let given = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (given) controller.error(new Error('MARKERROR'));
      else controller.enqueue(bytesOf(start));
      given = true;
    },
  });
}

export function fakeGithub(
  options: {
    issues?: FakeIssue[];
    trouble?: Partial<Record<Endpoint, Trouble>>;
    dropLabels?: boolean;
    tokenAnswer?: object;
  } = {},
): FakeGithub {
  const calls: GithubCall[] = [];
  const issues = [...(options.issues ?? [])];

  const answer = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const endpoint: Endpoint = url.pathname.startsWith('/app/') ? 'token' : method === 'GET' ? 'list' : 'create';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({
      endpoint,
      method,
      url,
      headers: new Headers(init.headers),
      body,
      redirect: init.redirect,
      signal: init.signal,
    });

    const trouble = options.trouble?.[endpoint];
    if (trouble === 'network') throw new TypeError('fetch failed');
    if (trouble === 'never') return new Promise<Response>(() => {});
    if (trouble === 'not_json') return new Response('<html>', { status: endpoint === 'list' ? 200 : 201 });
    if (trouble === 'breaks') return new Response(breakingStream('"to'), { status: endpoint === 'list' ? 200 : 201 });
    if (trouble === 'empty_object') return Response.json({}, { status: endpoint === 'list' ? 200 : 201 });
    if (typeof trouble === 'number') return Response.json({ message: 'no' }, { status: trouble });

    if (endpoint === 'token') {
      const answer = { repositories: [PRIVATE_REPOSITORY], ...options.tokenAnswer };
      return Response.json({ token: 'installation-token', ...answer }, { status: 201 });
    }
    if (endpoint === 'list') return Response.json(list(issues, url.searchParams));
    const labels: string[] = options.dropLabels ? [] : body.labels;
    issues.push(fakeIssue(body.title, { created_at: new Date(NOW).toISOString(), labels }));
    return Response.json({ number: issues.length, labels: labels.map((name) => ({ name })) }, { status: 201 });
  };

  return { fetch: answer as typeof fetch, calls, issues };
}

export interface Answer {
  status: number;
  text: string;
  json: any;
  headers: Headers;
  lines: string[];
  log: any;
}

export async function send(
  request: Request,
  github: FakeGithub = fakeGithub(),
  env: Environment = environment(),
  deadlineMs?: number,
): Promise<Answer> {
  const lines: string[] = [];
  const response = await handleReport(request, {
    fetch: github.fetch,
    now: () => NOW,
    env,
    log: (line) => lines.push(line),
    deadlineMs,
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: JSON.parse(text),
    headers: response.headers,
    lines,
    log: JSON.parse(lines[0]),
  };
}
