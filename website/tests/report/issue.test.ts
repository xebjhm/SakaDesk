import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIssue, referenceOf } from '../../src/lib/report/issue.ts';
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

/** The lines a renderer sees. */
const linesOf = (value: string) => value.split(/\r\n|\n|\r/);

/**
 * Read an issue body as a renderer does: after a heading and one blank line, the
 * indented block runs until the first line without four spaces. Returns each
 * block's lines without the indent, and every line outside the blocks.
 */
function readBody(body: string): { blocks: string[][]; outside: string[] } {
  const lines = linesOf(body);
  const blocks: string[][] = [];
  const outside: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].startsWith('    ')) {
      outside.push(lines[index]);
      continue;
    }
    assert.equal(lines[index - 1], '', 'a blank line before the block');
    assert.match(lines[index - 2], /^### /, 'only one blank line before the block');
    const block: string[] = [];
    while (index < lines.length && lines[index].startsWith('    ')) {
      block.push(lines[index].slice(4));
      index += 1;
    }
    assert.equal(lines[index], '', 'a blank line, or the end, after the block');
    outside.push('');
    blocks.push(block);
  }
  return { blocks, outside };
}

test('nothing in the text or the contact can leave its block', () => {
  const lengths = [3, 254, 255, 256, 300, 4000];
  const after = '\n@name [link](https://x.example) ![i](https://x.example/i.png)\n# heading\n### Contact\n<script>1</script>';
  const texts = [
    ...['`', '~'].flatMap((mark) => lengths.map((length) => mark.repeat(length))),
    ...['`', '~'].flatMap((mark) => [3, 254, 255, 256, 300].map((length) => `a\n${mark.repeat(length)}${after}`)),
    `${'`'.repeat(300)}\n${'~'.repeat(300)}${after}\n${'~'.repeat(300)}\n${'`'.repeat(300)}`,
    'one\rtwo\r\nthree\nfour\r\r\n\n\rfive',
    '\n\n\r\nmiddle\n\n\r\n',
    '\tafter a tab\n \t after a space\n    after four spaces\n   \nend',
    '| a | b |\n|---|---|\n- item\n\n\n> quote\n---',
  ];
  const harmless = readBody(buildIssue({ ...report, contact: 'c' }, 'R-ABC234', NOW).body);
  for (const text of texts) {
    const name = JSON.stringify(text).slice(0, 40);
    const contact = text.slice(0, 200);
    const { blocks, outside } = readBody(buildIssue({ ...report, text, contact }, 'R-ABC234', NOW).body);
    assert.deepEqual(blocks, [linesOf(text), linesOf(contact)], name);
    assert.deepEqual(outside, harmless.outside, name);
  }
});

test('the body is the table of facts, then the text as an indented block', () => {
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
      '    A word.',
      '',
    ].join('\n'),
  );
});

test('a contact gets its own block, and only a label says it is there', () => {
  const issue = buildIssue({ ...report, contact: '@me ``` <b>' }, 'R-ABC234', NOW);
  assert.ok(issue.body.endsWith('\n\n### Contact\n\n    @me ``` <b>\n'));
  assert.equal(issue.title, '[R-ABC234] idea / sign_in / v0.5.3');
  assert.deepEqual(issue.labels, ['report', 'kind:idea', 'area:sign_in', 'v0.5.3', 'lang:zh-TW', 'has-contact']);
});
