/** The receiver's configuration, read from the run-time environment. */

import { createPrivateKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

export const DEFAULT_DAILY_CAP = 60;
/** The issues one page of GitHub's list can hold: a higher cap could not be counted. */
export const MAX_DAILY_CAP = 100;

const NUMERIC_ID = /^[0-9]{1,20}$/;
const REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;

export type Environment = Record<string, string | undefined>;

export interface Config {
  appId: string;
  installationId: string;
  owner: string;
  repo: string;
  privateKey: KeyObject;
  dailyCap: number;
}

function parseKey(pem: string): KeyObject | null {
  try {
    // Hosting dashboards may store a line break as the two characters "\n".
    const key = createPrivateKey(pem.replaceAll('\\n', '\n'));
    return key.asymmetricKeyType === 'rsa' ? key : null;
  } catch {
    return null;
  }
}

function parseCap(value: string | undefined): number {
  if (value === undefined || !/^[1-9][0-9]{0,2}$/.test(value)) return DEFAULT_DAILY_CAP;
  const cap = Number(value);
  return cap <= MAX_DAILY_CAP ? cap : DEFAULT_DAILY_CAP;
}

/** The configuration, or `null` when a needed value is missing or cannot be used. */
export function readConfig(env: Environment): Config | null {
  const appId = env.REPORT_GITHUB_APP_ID?.trim() ?? '';
  const installationId = env.REPORT_GITHUB_INSTALLATION_ID?.trim() ?? '';
  const repo = REPO.exec(env.REPORT_GITHUB_REPO?.trim() ?? '');
  const privateKey = parseKey(env.REPORT_GITHUB_APP_PRIVATE_KEY?.trim() ?? '');

  if (!NUMERIC_ID.test(appId) || !NUMERIC_ID.test(installationId)) return null;
  if (!repo || repo[2] === '.' || repo[2] === '..' || !privateKey) return null;

  return {
    appId,
    installationId,
    owner: repo[1],
    repo: repo[2],
    privateKey,
    dailyCap: parseCap(env.REPORT_DAILY_CAP),
  };
}
