import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReport } from '../../src/lib/report/validate.ts';
import { bytesOf, diagnostics, payload } from './helpers.ts';

const parse = (value: unknown) => parseReport(bytesOf(value));
const without = (key: string) => {
  const value = payload();
  delete value[key];
  return value;
};

test('every allowed value and every limit is accepted', () => {
  const accepted: Array<Record<string, unknown>> = [
    { kind: 'idea' },
    ...['blogs', 'memories', 'backup', 'sign_in', 'app', 'other'].map((area) => ({ area })),
    ...['en', 'zh-TW', 'zh-CN', 'yue'].map((locale) => ({ locale })),
    { text: 'a'.repeat(4000) },
    { text: '\u{1F338}'.repeat(4000) },
    { text: ' "schema": \\ "kind":\n' },
    { contact: 'x' },
    { contact: '\u{1F338}'.repeat(200) },
    { app: { version: 'a'.repeat(32), sdk: '1.0.0-rc.1+b2' } },
    { os: { name: 'n'.repeat(32), release: '10.0 (22_H2)+x-y'.padEnd(64, '1') } },
  ];
  for (const changes of accepted) {
    assert.equal(typeof parse(payload(changes)), 'object', JSON.stringify(changes).slice(0, 80));
  }
});

test('the checked report carries the values as sent', () => {
  assert.deepEqual(parse(payload({ text: ' a\nb ', contact: 'c' })), {
    kind: 'problem',
    area: 'messages',
    text: ' a\nb ',
    contact: 'c',
    app: { version: '0.5.3', sdk: '0.5.1' },
    os: { name: 'Windows', release: '11' },
    locale: 'ja',
  });
});

test('a wrong shape is refused', () => {
  const app = { version: '0.5.3', sdk: '0.5.1' };
  const os = { name: 'Windows', release: '11' };
  const refused: Record<string, unknown> = {
    'a key too many': payload({ log: [] }),
    '__proto__ as a key': JSON.stringify(payload()).replace('{', '{"__proto__":{},'),
    ...Object.fromEntries(Object.keys(payload()).map((key) => [`${key} missing`, without(key)])),
    'schema as a string': payload({ schema: '1' }),
    'schema 1 with diagnostics': payload({ diagnostics: diagnostics() }),
    'unknown kind': payload({ kind: 'praise' }),
    'kind as a list': payload({ kind: ['problem'] }),
    'unknown area': payload({ area: 'toString' }),
    'unknown locale': payload({ locale: 'zh-tw' }),
    'empty text': payload({ text: '' }),
    'only spaces': payload({ text: ' \n\t\u3000' }),
    '4001 characters': payload({ text: 'a'.repeat(4001) }),
    '4001 emoji': payload({ text: '\u{1F338}'.repeat(4001) }),
    'text as a number': payload({ text: 5 }),
    'half an emoji': payload({ text: 'a\ud83c' }),
    'empty contact': payload({ contact: '' }),
    'contact null': payload({ contact: null }),
    'contact of 201': payload({ contact: 'x'.repeat(201) }),
    'version with a space': payload({ app: { ...app, version: '0.5 3' } }),
    'version with a line break': payload({ app: { ...app, version: '0.5.3\n' } }),
    'version of 33': payload({ app: { ...app, version: '1'.repeat(33) } }),
    'sdk empty': payload({ app: { ...app, sdk: '' } }),
    'app with a key too many': payload({ app: { ...app, python: '3' } }),
    'app as a list': payload({ app: ['0.5.3', '0.5.1'] }),
    'app null': payload({ app: null }),
    'os name with a pipe': payload({ os: { ...os, name: 'a|b' } }),
    'os name with a backtick': payload({ os: { ...os, name: 'a`b' } }),
    'os name of 33': payload({ os: { ...os, name: 'a'.repeat(33) } }),
    'os release of 65': payload({ os: { ...os, release: '1'.repeat(65) } }),
    'os without release': payload({ os: { name: 'Windows' } }),
    'an array': [payload()],
    'null': 'null',
    'a string': '"text"',
    'deep nesting as the text': JSON.stringify(payload({ text: 0 })).replace(
      '"text":0',
      `"text":${'['.repeat(20000)}${']'.repeat(20000)}`,
    ),
  };
  for (const [name, value] of Object.entries(refused)) assert.equal(parse(value), 'shape', name);
});

test('a key written twice is refused at every level', () => {
  const json = JSON.stringify(payload());
  for (const twice of [
    json.replace('"kind":"problem"', '"kind":"problem","kind":"problem"'),
    json.replace('"kind":"problem"', '"kind":"x","\\u006bind" : "problem"'),
    json.replace('"sdk":', '"sdk":"1","sdk":'),
    json.replace('"release":', '"release":"1","release":'),
  ]) {
    assert.notEqual(twice, json);
    assert.equal(parse(twice), 'shape');
  }
});

test('what is not UTF-8 JSON is refused', () => {
  const [head, tail] = JSON.stringify(payload({ text: '#' })).split('#');
  const broken = Buffer.concat([Buffer.from(head), Buffer.from([0xe3, 0x81]), Buffer.from(tail)]);
  assert.equal(parseReport(broken), 'json');
  assert.equal(parseReport(Buffer.from(JSON.stringify(payload()), 'utf16le')), 'json');
  for (const text of ['', '{', 'text=hello', '\ufeff{}', '['.repeat(49000)]) assert.equal(parse(text), 'json');
});

/** `levels` objects, each but the innermost holding the next one. */
const nested = (levels: number): object => (levels === 1 ? {} : { in: nested(levels - 1) });

const keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, 1]));

const attached = (changes: Record<string, unknown>) => payload({ schema: 2, diagnostics: diagnostics(changes) });

test('schema 2 without diagnostics is accepted', () => {
  const report = parse(payload({ schema: 2 }));
  assert.equal(typeof report, 'object');
  assert.equal(Object.hasOwn(report as object, 'diagnostics'), false);
});

test('schema 2 with a whole attachment is accepted', () => {
  const report = parse(payload({ schema: 2, contact: 'c', diagnostics: diagnostics() }));
  assert.deepEqual((report as { diagnostics: unknown }).diagnostics, diagnostics());

  const limits: Array<Record<string, unknown>> = [
    { facts: {}, errors: [], trail: [], crash: '' },
    { facts: nested(5) },
    { facts: keys(200) },
    { facts: { a: keys(199) } },
    { errors: ['{"a":1,"a":2}'], crash: '"errors": \\' },
    { omitted: { errors: 12, trail: 300, crash_chars: 64000 } },
  ];
  for (const changes of limits) {
    assert.equal(typeof parse(attached(changes)), 'object', JSON.stringify(changes).slice(0, 80));
  }
});

test('an attachment with an unknown key, a number in errors, or facts nested too deep is refused', () => {
  const omitted = { errors: 0, trail: 0, crash_chars: 0 };
  const missing = (key: string) => {
    const value = diagnostics();
    delete value[key];
    return payload({ schema: 2, diagnostics: value });
  };
  const refused: Record<string, unknown> = {
    'an unknown key': attached({ log: [] }),
    ...Object.fromEntries(Object.keys(diagnostics()).map((key) => [`${key} missing`, missing(key)])),
    'diagnostics null': payload({ schema: 2, diagnostics: null }),
    'diagnostics as a list': payload({ schema: 2, diagnostics: [] }),
    'a number in errors': attached({ errors: ['a', 1] }),
    'errors as a string': attached({ errors: 'a' }),
    'an object in trail': attached({ trail: [{}] }),
    'crash null': attached({ crash: null }),
    'facts as a list': attached({ facts: [] }),
    'a list in facts': attached({ facts: { sync: { queue: [] } } }),
    'facts nested too deep': attached({ facts: nested(6) }),
    '201 keys': attached({ facts: keys(201) }),
    '201 keys, nested': attached({ facts: { a: keys(200) } }),
    'omitted without a count': attached({ omitted: { errors: 0, trail: 0 } }),
    'omitted with a key too many': attached({ omitted: { ...omitted, facts: 0 } }),
    'a negative count': attached({ omitted: { ...omitted, trail: -1 } }),
    'a fraction as a count': attached({ omitted: { ...omitted, errors: 0.5 } }),
    'a count as a string': attached({ omitted: { ...omitted, crash_chars: '0' } }),
    'half an emoji in errors': attached({ errors: ['a\ud83c'] }),
    'half an emoji in trail': attached({ trail: ['\udf38'] }),
    'half an emoji in crash': attached({ crash: '\ud83c' }),
    'half an emoji in a fact': attached({ facts: { a: '\ud83c' } }),
    'half an emoji in a fact name': attached({ facts: { '\ud83c': 1 } }),
  };
  for (const [name, value] of Object.entries(refused)) assert.equal(parse(value), 'shape', name);

  const json = JSON.stringify(attached({}));
  for (const twice of [
    json.replace('"crash":', '"crash":"","crash":'),
    json.replace('"ram_gb":', '"ram_gb":1,"ram_gb":'),
    json.replace('"crash_chars":', '"crash_chars":0,"crash_chars":'),
  ]) {
    assert.notEqual(twice, json);
    assert.equal(parse(twice), 'shape');
  }
});

test('schema 3 is refused', () => {
  assert.equal(parse(payload({ schema: 3 })), 'shape');
  assert.equal(parse(payload({ schema: 3, diagnostics: diagnostics() })), 'shape');
});
