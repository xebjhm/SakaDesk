import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { readConfig } from '../../src/lib/report/config.ts';
import { environment, privateKey } from './helpers.ts';

test('a full environment is usable, and the cap is 60 unless said otherwise', () => {
  const config = readConfig(environment());
  assert.ok(config);
  assert.equal(config.appId, '918273');
  assert.equal(config.installationId, '64738291');
  assert.equal(config.owner, 'example-owner');
  assert.equal(config.repo, 'example-reports');
  assert.equal(config.dailyCap, 60);
});

test('each of the four values is needed and checked', () => {
  const elliptic = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  }).privateKey;
  const unusable: Record<string, Array<string | undefined>> = {
    REPORT_GITHUB_APP_ID: [undefined, '', 'abc', '1/2'],
    REPORT_GITHUB_INSTALLATION_ID: [undefined, '', '12/../3', '-1'],
    REPORT_GITHUB_REPO: [undefined, '', 'name', 'a/b/c', '-a/b', 'a b/c', 'a/..', 'a/.', 'a/b?c', 'a/'],
    REPORT_GITHUB_APP_PRIVATE_KEY: [undefined, '', 'not a key', privateKey.slice(0, 200), elliptic],
  };
  for (const [name, values] of Object.entries(unusable)) {
    values.forEach((value, index) => {
      assert.equal(readConfig(environment({ [name]: value })), null, `${name}, case ${index}`);
    });
  }
});

test('the key works with the two characters \\n in place of line breaks', () => {
  const escaped = privateKey.replaceAll('\n', '\\n');
  assert.ok(!escaped.includes('\n'));
  assert.ok(readConfig(environment({ REPORT_GITHUB_APP_PRIVATE_KEY: escaped })));
});

test('the cap is a whole number from 1 to 100, else 60', () => {
  const cases: Array<[string, number]> = [
    ['1', 1],
    ['100', 100],
    ['0', 60],
    ['101', 60],
    ['500', 60],
    ['-5', 60],
    ['7.5', 60],
    ['1e2', 60],
    ['many', 60],
    ['', 60],
  ];
  for (const [value, cap] of cases) assert.equal(readConfig(environment({ REPORT_DAILY_CAP: value }))?.dailyCap, cap);
});
