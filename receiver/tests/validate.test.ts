import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseForget, parseNote } from '../src/validate.ts';
import { bytesOf, ID, note, OTHER_ID, schema } from './helpers.ts';

const WEEKS = ['2026-W53'];
const parse = (value: unknown) => parseNote(bytesOf(value), schema, WEEKS);

test('a note is taken apart from its number', () => {
  assert.deepEqual(parse(note()), {
    id: ID,
    note: {
      week: '2026-W53',
      version: '0.7.0',
      windows: '11',
      language: 'ja',
      features: ['chats', 'tray'],
      problems: ['sync_failed'],
    },
  });
});

test('every listed value and empty lists pass', () => {
  for (const windows of schema.windows) assert.equal(typeof parse(note({ windows })), 'object');
  for (const language of schema.languages) assert.equal(typeof parse(note({ language })), 'object');
  assert.equal(typeof parse(note({ features: schema.features, problems: schema.problems })), 'object');
  assert.equal(typeof parse(note({ features: [], problems: [], version: '999.999.999' })), 'object');
});

test('text that is not JSON in UTF-8 is refused', () => {
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytesOf(note())]);
  for (const body of ['', '{', 'note', Buffer.from([0x22, 0xff, 0x22]), bom]) {
    assert.equal(parse(body), 'not_json');
  }
});

test('anything outside the shape is refused', () => {
  const without = (key: string) => {
    const value = note();
    delete value[key];
    return value;
  };
  const bad: unknown[] = [
    'null',
    '[]',
    '1',
    ...Object.keys(note()).map(without),
    note({ extra: 1 }),
    note({ schema: 2 }),
    note({ schema: '1' }),
    note({ id: ID.toUpperCase() }),
    note({ id: ID.slice(1) }),
    note({ id: `${ID}0` }),
    note({ id: null }),
    note({ version: '0.7' }),
    note({ version: '0.7.0\n' }),
    note({ version: '1000.0.0' }),
    note({ version: '0.7.0-rc1' }),
    note({ windows: 11 }),
    note({ windows: '12' }),
    note({ language: 'fr' }),
    note({ features: 'chats' }),
    note({ features: ['unknown'] }),
    note({ features: [1] }),
    note({ features: [{ chats: 1 }] }),
    note({ features: ['chats', 'chats'] }),
    note({ features: ['tray', 'chats'] }),
    note({ problems: ['chats'] }),
    note({ problems: null }),
    JSON.stringify(note()).replace('{', '{"windows":"10",'),
    JSON.stringify(note()).replace('{', '{"wi\\u006edows":"10",'),
  ];
  for (const value of bad) assert.equal(parse(value), 'bad_shape', JSON.stringify(value));
});

test('another week is refused', () => {
  for (const week of ['2026-W52', '2027-W01', '2026-53', '', 53]) {
    assert.equal(parse(note({ week })), 'bad_week');
  }
});

test('forget takes 1 to 32 numbers', () => {
  const forget = (value: unknown) => parseForget(bytesOf(value));
  assert.deepEqual(forget({ ids: [ID, OTHER_ID] }), [ID, OTHER_ID]);
  assert.equal(forget({ ids: Array(32).fill(ID) }).length, 32);
  assert.equal(forget('{'), 'not_json');
  const bad: unknown[] = [
    { ids: [] },
    { ids: Array(33).fill(ID) },
    { ids: ID },
    { ids: [ID, 'x'] },
    { ids: [ID.toUpperCase()] },
    { ids: [ID], more: true },
    {},
    [ID],
    `{"ids":["${ID}"],"ids":["${OTHER_ID}"]}`,
  ];
  for (const value of bad) assert.equal(forget(value), 'bad_shape', JSON.stringify(value));
});
