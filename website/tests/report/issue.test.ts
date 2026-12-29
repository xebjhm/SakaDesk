import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIssue, fenced, referenceOf } from '../../src/lib/report/issue.ts';
import type { Report } from '../../src/lib/report/validate.ts';
import { bytesOf, NOW } from './helpers.ts';

const report: Report = {
  kind: 'idea',
  area: 'sign_in',
  text: 'A word.',
  contact: null,
  app: { version: '0.5.3', sdk: '0.5.1' },
  os: { name: 'Windows', release: '11' },
  locale: 'zh-TW',
};

test('the reference is stable, changes with a byte, and has the agreed form', () => {
  const reference = referenceOf(bytesOf('{"a":1}'));
  assert.equal(referenceOf(bytesOf('{"a":1}')), reference);
  assert.notEqual(referenceOf(bytesOf('{"a":2}')), reference);
  for (let index = 0; index < 200; index += 1) {
    assert.match(referenceOf(bytesOf(`body ${index}`)), /^R-[2-9A-HJ-NP-Z]{6}$/);
  }
});

test('the fence is longer than any run of backticks and the text is unchanged in it', () => {
  const cases: Array<[string, number]> = [
    ['no backticks', 3],
    ['a `word` and ``two``', 3],
    ['```\ncode\n```', 4],
    ['````\ncode\n````', 5],
    [`${'`'.repeat(10)}\nout?`, 11],
    ['`'.repeat(4000), 4001],
    ['~~~\ntildes\n~~~~~~~~', 3],
    ['  ```\n\t```\r\n```\r```', 4],
    ['ends with a run ```', 4],
    ['@name [link](https://x.example) ![i](https://x.example/i.png) <script>alert(1)</script>\n\n# h\n| a |', 3],
  ];
  for (const [text, length] of cases) {
    const fence = '`'.repeat(length);
    assert.equal(fenced(text), `${fence}\n${text}\n${fence}`);
  }
});

test('the body is the table of facts, then the fenced text', () => {
  assert.equal(
    buildIssue(report, 'R-ABC234', NOW).body,
    [
      '| Fact | Value |',
      '|---|---|',
      '| Reference | `R-ABC234` |',
      '| Kind | `idea` |',
      '| Area | `sign_in` |',
      '| App version | `0.5.3` |',
      '| SDK version | `0.5.1` |',
      '| Operating system | `Windows 11` |',
      '| Language | `zh-TW` |',
      '| Received at (UTC) | `2026-01-15T12:00:00.000Z` |',
      '',
      '### What the person wrote',
      '',
      '```',
      'A word.',
      '```',
      '',
    ].join('\n'),
  );
});

test('a contact gets its own fence, and only a label says it is there', () => {
  const issue = buildIssue({ ...report, contact: '@me ``` <b>' }, 'R-ABC234', NOW);
  assert.ok(issue.body.endsWith('\n\n### Contact\n\n````\n@me ``` <b>\n````\n'));
  assert.equal(issue.title, '[R-ABC234] idea / sign_in / v0.5.3');
  assert.deepEqual(issue.labels, ['report', 'kind:idea', 'area:sign_in', 'v0.5.3', 'lang:zh-TW', 'has-contact']);
});
