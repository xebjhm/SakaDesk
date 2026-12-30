import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReport } from '../../src/lib/report/validate.ts';
import { bytesOf, payload } from './helpers.ts';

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
    'schema 2': payload({ schema: 2 }),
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
