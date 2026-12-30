/**
 * One request in, one answer and one log line out. Neither ever repeats anything
 * from the request or the configuration. The contract is in README.md beside this file.
 */

import { readConfig } from './config.ts';
import type { Environment } from './config.ts';
import { createIssue, GithubFailure, installationToken, recentTitles } from './github.ts';
import type { Connection, FailureCode } from './github.ts';
import { buildIssue, referenceOf, titleMark } from './issue.ts';
import { parseReport } from './validate.ts';

export const MAX_BODY_BYTES = 49_152;
/** For the whole request. The app gives up after 10 seconds. */
export const DEADLINE_MS = 8_000;

const JSON_MEDIA_TYPE = /^application\/json\s*(?:;\s*charset\s*=\s*"?utf-8"?\s*)?$/i;

export interface Dependencies {
  fetch: typeof fetch;
  now: () => number;
  env: Environment;
  log: (line: string) => void;
  deadlineMs?: number;
}

type Step = 'method' | 'media_type' | 'user_agent' | 'size' | 'json' | 'shape' | 'config' | 'token' | 'list' | 'create';

type Outcome = 'filed' | 'repeat' | 'refused' | 'not_configured' | 'cap' | 'deadline' | 'unexpected' | FailureCode;

/** How far the request got; the log line is made from it. */
interface Progress {
  step: Step;
  bytes: number | null;
  githubStatus: number | null;
}

interface Ending {
  status: number;
  outcome: Outcome;
  body: { ref: string } | { error: string };
}

function refused(status: number, error: string): Ending {
  return { status, outcome: 'refused', body: { error } };
}

function closed(outcome: Outcome): Ending {
  return { status: 503, outcome, body: { error: 'closed' } };
}

/** The body, or `null` when it is over the limit, by its declared or its real size. */
async function readBody(request: Request): Promise<Uint8Array | null> {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    // The stream is left unread, not cancelled: cancelling can close the
    // connection the answer still has to go out on.
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(value);
  }
}

async function receive(
  request: Request,
  deps: Dependencies,
  signal: AbortSignal,
  progress: Progress,
): Promise<Ending> {
  if (request.method !== 'POST') return refused(405, 'method');

  progress.step = 'media_type';
  if (!JSON_MEDIA_TYPE.test(request.headers.get('content-type') ?? '')) return refused(415, 'media_type');

  progress.step = 'user_agent';
  if (!request.headers.get('user-agent')?.startsWith('SakaDesk/')) return refused(400, 'invalid');

  progress.step = 'size';
  const body = await readBody(request);
  if (body === null) return refused(413, 'too_large');
  progress.bytes = body.byteLength;

  progress.step = 'json';
  const report = parseReport(body);
  if (typeof report === 'string') {
    progress.step = report;
    return refused(400, 'invalid');
  }

  progress.step = 'config';
  const config = readConfig(deps.env);
  if (!config) return closed('not_configured');

  const now = deps.now();
  const reference = referenceOf(body);
  const connection: Connection = {
    fetch: deps.fetch,
    signal,
    onStatus: (status) => {
      progress.githubStatus = status;
    },
  };

  progress.step = 'token';
  const token = await installationToken(connection, config, now);

  progress.step = 'list';
  const titles = await recentTitles(connection, config, token, now);
  if (titles.some((title) => title.includes(titleMark(reference)))) {
    return { status: 201, outcome: 'repeat', body: { ref: reference } };
  }
  if (titles.length >= config.dailyCap) return closed('cap');

  progress.step = 'create';
  await createIssue(connection, config, token, buildIssue(report, reference, now));
  return { status: 201, outcome: 'filed', body: { ref: reference } };
}

export async function handleReport(request: Request, deps: Dependencies): Promise<Response> {
  const startedAt = deps.now();
  const progress: Progress = { step: 'method', bytes: null, githubStatus: null };
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Ending>((resolve) => {
    timer = setTimeout(() => {
      resolve(closed('deadline'));
      abort.abort();
    }, deps.deadlineMs ?? DEADLINE_MS);
  });

  let ending: Ending;
  try {
    ending = await Promise.race([receive(request, deps, abort.signal, progress), deadline]);
  } catch (error) {
    ending = closed(error instanceof GithubFailure ? error.code : 'unexpected');
  } finally {
    clearTimeout(timer);
  }

  deps.log(
    JSON.stringify({
      event: 'report_received',
      outcome: ending.outcome,
      status: ending.status,
      github_status: progress.githubStatus,
      step: progress.step,
      bytes: progress.bytes,
      ms: deps.now() - startedAt,
    }),
  );

  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (ending.status === 405) headers.set('Allow', 'POST');
  return new Response(JSON.stringify(ending.body), { status: ending.status, headers });
}
