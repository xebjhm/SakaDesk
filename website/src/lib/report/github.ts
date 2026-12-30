/**
 * The three GitHub requests a report needs. Each is made once: anything but the
 * expected answer throws a `GithubFailure`, which carries a code and nothing
 * GitHub or the person wrote.
 */

import { sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { MAX_DAILY_CAP } from './config.ts';
import type { Config } from './config.ts';
import type { NewIssue } from './issue.ts';

const API = 'https://api.github.com';
const DAY_MS = 24 * 60 * 60 * 1000;
/** One page, which GitHub limits to 100; the daily cap can be no higher. */
const MAX_LISTED = MAX_DAILY_CAP;

export type FailureCode = 'github_refused' | 'github_answer' | 'network' | 'not_private';

export class GithubFailure extends Error {
  code: FailureCode;

  constructor(code: FailureCode) {
    super(code);
    this.code = code;
  }
}

export interface Connection {
  fetch: typeof fetch;
  signal: AbortSignal;
  /** Told `null` when a request starts and its HTTP status when an answer arrives. */
  onStatus: (status: number | null) => void;
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** The App's own short-lived token (RS256), good for asking for an installation token. */
export function appJwt(appId: string, privateKey: KeyObject, now: number): string {
  const seconds = Math.floor(now / 1000);
  const content = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
    iat: seconds - 60,
    exp: seconds + 9 * 60,
    iss: appId,
  })}`;
  return `${content}.${sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url')}`;
}

/** Let go of an answer nobody will read, so that it does not hold its connection. */
function discard(response: Response): void {
  response.body?.cancel().catch(() => {});
}

async function call(
  connection: Connection,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  expectedStatus: number,
  body?: object,
): Promise<Response> {
  connection.onStatus(null);
  let response: Response;
  try {
    response = await connection.fetch(`${API}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'report-receiver',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: connection.signal,
    });
  } catch {
    throw new GithubFailure('network');
  }
  connection.onStatus(response.status);
  if (response.status !== expectedStatus) {
    discard(response);
    throw new GithubFailure('github_refused');
  }
  return response;
}

async function jsonOf(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new GithubFailure('network');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new GithubFailure('github_answer');
  }
}

/** Whether `repositories` is exactly the configured repository, marked private. */
function isOurPrivateRepository(repositories: unknown, config: Config): boolean {
  if (!Array.isArray(repositories) || repositories.length !== 1) return false;
  const repository = repositories[0] as { full_name?: unknown; private?: unknown } | null;
  return (
    typeof repository?.full_name === 'string' &&
    repository.full_name.toLowerCase() === `${config.owner}/${config.repo}`.toLowerCase() &&
    repository.private === true
  );
}

/**
 * A token for the one repository, allowed to write issues and nothing else.
 * GitHub names the repository in the same answer; unless that says it is the
 * configured one and private, there is no token: a report must never be public.
 */
export async function installationToken(connection: Connection, config: Config, now: number): Promise<string> {
  const response = await call(
    connection,
    appJwt(config.appId, config.privateKey, now),
    'POST',
    `/app/installations/${config.installationId}/access_tokens`,
    201,
    { repositories: [config.repo], permissions: { issues: 'write' } },
  );
  const answer = (await jsonOf(response)) as { token?: unknown; repositories?: unknown } | null;
  if (typeof answer?.token !== 'string' || answer.token === '') throw new GithubFailure('github_answer');
  if (!isOurPrivateRepository(answer.repositories, config)) throw new GithubFailure('not_private');
  return answer.token;
}

/**
 * The titles of the issues created in the last 24 hours, open or closed, at most
 * `MAX_LISTED` of the newest. Labels play no part: the repository holds only
 * reports, and one whose labels were not set still counts.
 */
export async function recentTitles(
  connection: Connection,
  config: Config,
  token: string,
  now: number,
): Promise<string[]> {
  const windowStart = now - DAY_MS;
  const query = new URLSearchParams({
    state: 'all',
    sort: 'created',
    direction: 'desc',
    since: new Date(windowStart).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    per_page: String(MAX_LISTED),
  });
  const issues = await jsonOf(
    await call(connection, token, 'GET', `/repos/${config.owner}/${config.repo}/issues?${query}`, 200),
  );
  if (!Array.isArray(issues)) throw new GithubFailure('github_answer');

  const titles: string[] = [];
  for (const issue of issues as Array<{ title?: unknown; created_at?: unknown } | null>) {
    const createdAt = typeof issue?.created_at === 'string' ? Date.parse(issue.created_at) : NaN;
    if (typeof issue?.title !== 'string' || Number.isNaN(createdAt)) throw new GithubFailure('github_answer');
    // `since` goes by the time of the last update, so older issues can be listed too.
    if (createdAt >= windowStart) titles.push(issue.title);
  }
  return titles;
}

/** File the issue. The status says that it exists; the rest of the answer is not needed. */
export async function createIssue(
  connection: Connection,
  config: Config,
  token: string,
  issue: NewIssue,
): Promise<void> {
  discard(await call(connection, token, 'POST', `/repos/${config.owner}/${config.repo}/issues`, 201, issue));
}
