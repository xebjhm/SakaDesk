import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIssue, referenceOf } from '../../src/lib/report/issue.ts';
import { MAX_BODY_BYTES } from '../../src/lib/report/handler.ts';
import { parseReport } from '../../src/lib/report/validate.ts';
import type { Diagnostics, Report } from '../../src/lib/report/validate.ts';
import { bytesOf, diagnostics, NOW, payload } from './helpers.ts';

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

/**
 * The collapsed blocks of an issue body: each summary, and its lines without the
 * indent. Fails unless every line between the two blank lines is indented or blank.
 */
function collapsedBlocks(body: string): Array<{ summary: string; lines: string[] }> {
  const lines = linesOf(body);
  const blocks: Array<{ summary: string; lines: string[] }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const opening = /^<details><summary>(.*)<\/summary>$/.exec(lines[index]);
    if (!opening) continue;
    assert.equal(lines[index + 1], '', 'a blank line after the summary');
    const end = lines.indexOf('</details>', index);
    assert.ok(end > index, 'the block is closed');
    assert.equal(lines[end - 1], '', 'a blank line before the closing tag');
    const inside = lines.slice(index + 2, end - 1);
    for (const line of inside) assert.ok(line.startsWith('    '), `in column 0: ${line}`);
    blocks.push({ summary: opening[1], lines: inside.map((line) => line.slice(4)) });
    index = end;
  }
  return blocks;
}

const attachment = (changes: Record<string, unknown> = {}) => diagnostics(changes) as unknown as Diagnostics;

test('the issue shows each part collapsed and indented', () => {
  const plain = buildIssue(report, 'R-ABC234', NOW);
  const issue = buildIssue(
    { ...report, diagnostics: attachment({ omitted: { errors: 3, trail: 0, crash_chars: 40 } }) },
    'R-ABC234',
    NOW,
  );

  assert.equal(issue.title, plain.title);
  assert.deepEqual(issue.labels, plain.labels);
  assert.ok(issue.body.startsWith(`${plain.body}\n<details>`));
  assert.ok(issue.body.endsWith('\n\n</details>\n'));
  assert.deepEqual(collapsedBlocks(issue.body), [
    {
      summary: 'This PC and sync',
      lines: [
        'machine.app_version: 0.5.3',
        'machine.ram_gb: 16',
        'machine.frozen: true',
        'machine.webview2_version: null',
        'sync.first_sync.hinatazaka46: done',
        'sync.queue.running: null',
        'sync.queue.waiting: 0',
        'sync.services.hinatazaka46.state: idle',
        'sync.services.hinatazaka46.phase: null',
        'sync.services.hinatazaka46.completed: 3',
        'sync.services.hinatazaka46.total: 4',
        'sync.services.hinatazaka46.failed: 1',
        'sync.services.hinatazaka46.error_code: null',
        'sync.free_gb: 12.5',
      ],
    },
    {
      summary: 'Recent errors (1, 3 left out)',
      lines: ['Traceback (most recent call last):', '  File "a.py", line 1', 'ValueError'],
    },
    { summary: 'Activity trail (2)', lines: ['sync_started', 'sync_finished'] },
    { summary: 'Last crash (29 characters, 40 characters left out)', lines: ['crash line one', 'crash line two'] },
  ]);
});

test('an empty part says there is none', () => {
  const empty = attachment({ facts: { sync: { first_sync: {} } }, errors: [], trail: [], crash: '' });
  assert.deepEqual(
    collapsedBlocks(buildIssue({ ...report, diagnostics: empty }, 'R-ABC234', NOW).body),
    [
      { summary: 'This PC and sync', lines: ['sync.first_sync: (none)'] },
      { summary: 'Recent errors (0)', lines: ['(none)'] },
      { summary: 'Activity trail (0)', lines: ['(none)'] },
      { summary: 'Last crash (0 characters)', lines: ['(none)'] },
    ],
  );
});

test('an attachment holding "</details>", "@someone" and a code fence cannot break out of its block', () => {
  const attack = 'a\n\n</details>\r\n@someone\r```\n<script>1</script>\n\n# heading';
  const hostile = attachment({ facts: { [attack]: attack }, errors: [attack], trail: [attack], crash: attack });
  const { body } = buildIssue({ ...report, diagnostics: hostile }, 'R-ABC234', NOW);

  const blocks = collapsedBlocks(body);
  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks[1].lines, linesOf(attack));
  assert.deepEqual(blocks[2].lines, linesOf(attack));
  assert.deepEqual(blocks[3].lines, linesOf(attack));

  const lines = linesOf(body);
  assert.equal(lines.filter((line) => line === '</details>').length, 4);
  for (const line of lines) {
    if (/@someone|```|<script>|# heading/.test(line)) assert.ok(line.startsWith('    '), line);
    if (line.includes('</details>')) assert.ok(line === '</details>' || line.startsWith('    '), line);
  }
  for (const { summary } of blocks) assert.doesNotMatch(summary, /someone|script|heading/);
});

test('the largest accepted body gives an issue under 65,536 characters', () => {
  /** Fill one string of the request with line breaks, the costliest thing to indent. */
  const largest = (build: (breaks: string) => Record<string, unknown>) => {
    const sizeOf = (breaks: number) => bytesOf(build('\n'.repeat(breaks))).byteLength;
    // A line break is two bytes in JSON.
    const bytes = bytesOf(build('\n'.repeat(Math.floor((MAX_BODY_BYTES - sizeOf(0)) / 2))));
    assert.ok(bytes.byteLength <= MAX_BODY_BYTES && bytes.byteLength >= MAX_BODY_BYTES - 1);
    const parsed = parseReport(bytes);
    assert.equal(typeof parsed, 'object');
    return buildIssue(parsed as Report, 'R-ABC234', NOW).body;
  };
  const text = `x${'\n'.repeat(3999)}`;
  const requests = [
    (breaks: string) => ({ crash: `${breaks}newest` }),
    (breaks: string) => ({ errors: [`${breaks}newest`] }),
    (breaks: string) => ({ trail: [breaks, 'newest'] }),
    (breaks: string) => ({ facts: { first: `newest${breaks}` } }),
  ];
  for (const changes of requests) {
    const body = largest((breaks) =>
      payload({ schema: 2, text, contact: 'c', diagnostics: diagnostics(changes(breaks)) }),
    );
    assert.ok(body.length < 65_536, `${body.length}`);
    // Only the attachment is cut: what the person wrote is there whole.
    const person = readBody(body.slice(0, body.indexOf('\n<details>')));
    assert.deepEqual(person.blocks, [linesOf(text), ['c']]);
    const blocks = collapsedBlocks(body);
    assert.equal(blocks.length, 4);
    assert.equal(blocks.filter(({ summary }) => summary.includes('cut to fit')).length, 1);
    assert.ok(blocks.some(({ lines }) => lines.some((line) => line.includes('newest'))));
  }
});
