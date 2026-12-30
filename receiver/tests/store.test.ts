/**
 * What the SQL store hands to the database. The statements themselves are not
 * run here.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sqlStore } from '../src/store.ts';
import type { Note } from '../src/validate.ts';

const NOTE: Note = {
  week: '2026-W53',
  version: '0.7.0',
  windows: '11',
  language: 'ja',
  features: ['chats', 'tray'],
  problems: [],
};

function recorded(rows: unknown[] = []) {
  const calls: Array<{ text: string; params: string[] }> = [];
  const store = sqlStore(async (text, params) => {
    calls.push({ text, params });
    return rows;
  });
  return { calls, store };
}

/** Each placeholder has a parameter, and there is only one statement. */
function assertOneStatement({ text, params }: { text: string; params: string[] }): void {
  const placeholders = new Set(text.match(/\$\d+/g));
  assert.deepEqual(
    [...placeholders].sort(),
    params.map((_, index) => `$${index + 1}`),
  );
  assert.ok(!text.includes(';'));
  for (const value of params) assert.ok(!text.includes(value), value);
}

test('storing and counting are one statement with parameters only', async () => {
  const { calls, store } = recorded([{ field: 'windows' }]);
  assert.equal(await store.add('a'.repeat(64), NOTE), true);

  assert.equal(calls.length, 1);
  assertOneStatement(calls[0]);
  assert.deepEqual(calls[0].params, ['a'.repeat(64), '2026-W53', '0.7.0', '11', 'ja', '["chats","tray"]', '[]']);
  assert.match(calls[0].text, /INSERT INTO usage_notes[\s\S]*ON CONFLICT \(id_hash\) DO NOTHING/);
  assert.match(calls[0].text, /INSERT INTO usage_totals[\s\S]*FROM stored/);
});

test('no returned row means the note was already there', async () => {
  assert.equal(await recorded([]).store.add('a'.repeat(64), NOTE), false);
});

test('forgetting is one statement that subtracts only what it deleted and still counts', async () => {
  const { calls, store } = recorded();
  await store.forget(['a'.repeat(64), 'b'.repeat(64)], '2026-W40');

  assert.equal(calls.length, 1);
  assertOneStatement(calls[0]);
  assert.deepEqual(calls[0].params, [JSON.stringify(['a'.repeat(64), 'b'.repeat(64)]), '2026-W40']);
  assert.match(calls[0].text, /DELETE FROM usage_notes[\s\S]*FROM gone[\s\S]*gone\.week >= \$2/);
  assert.match(calls[0].text, /GREATEST\(total\.count - locked\.n, 0\)/);
});

test('expiry deletes notes only', async () => {
  const { calls, store } = recorded();
  await store.expire('2026-W40');

  assert.equal(calls.length, 1);
  assertOneStatement(calls[0]);
  assert.equal(calls[0].text, 'DELETE FROM usage_notes WHERE week < $1');
});

/**
 * The statements in full, spacing aside. Nothing here runs them, so any change
 * to one must be made twice, and tried against a database (../README.md).
 */
const STATEMENTS = {
  add: `
    WITH stored AS (
      INSERT INTO usage_notes (id_hash, week, version, windows, language, features, problems)
      VALUES ($1, $2, $3, $4, $5, $6::text::jsonb, $7::text::jsonb)
      ON CONFLICT (id_hash) DO NOTHING
      RETURNING week, version, windows, language, features, problems
    )
    INSERT INTO usage_totals (week, version, field, value, count)
    SELECT stored.week, stored.version, part.field, part.value, 1
    FROM stored
    CROSS JOIN LATERAL (
      SELECT 'windows' AS field, stored.windows AS value
      UNION ALL SELECT 'language', stored.language
      UNION ALL SELECT 'features', jsonb_array_elements_text(stored.features)
      UNION ALL SELECT 'problems', jsonb_array_elements_text(stored.problems)
    ) AS part
    ORDER BY part.field, part.value
    ON CONFLICT (week, version, field, value) DO UPDATE SET count = usage_totals.count + 1
    RETURNING field`,
  forget: `
    WITH gone AS (
      DELETE FROM usage_notes
      WHERE id_hash IN (SELECT jsonb_array_elements_text($1::text::jsonb))
      RETURNING week, version, windows, language, features, problems
    ),
    less AS (
      SELECT gone.week, gone.version, part.field, part.value, COUNT(*) AS n
      FROM gone
      CROSS JOIN LATERAL (
        SELECT 'windows' AS field, gone.windows AS value
        UNION ALL SELECT 'language', gone.language
        UNION ALL SELECT 'features', jsonb_array_elements_text(gone.features)
        UNION ALL SELECT 'problems', jsonb_array_elements_text(gone.problems)
      ) AS part
      WHERE gone.week >= $2
      GROUP BY gone.week, gone.version, part.field, part.value
    ),
    locked AS (
      SELECT total.week, total.version, total.field, total.value, less.n
      FROM usage_totals AS total
      JOIN less ON total.week = less.week AND total.version = less.version
        AND total.field = less.field AND total.value = less.value
      ORDER BY total.week, total.version, total.field, total.value
      FOR UPDATE OF total
    )
    UPDATE usage_totals AS total
    SET count = GREATEST(total.count - locked.n, 0)
    FROM locked
    WHERE total.week = locked.week AND total.version = locked.version
      AND total.field = locked.field AND total.value = locked.value`,
  expire: `DELETE FROM usage_notes WHERE week < $1`,
};

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

test('each statement is exactly the agreed text', async () => {
  const { calls, store } = recorded();
  await store.add('a'.repeat(64), NOTE);
  await store.forget(['a'.repeat(64)], '2026-W40');
  await store.expire('2026-W40');

  assert.deepEqual(
    calls.map((call) => flat(call.text)),
    [STATEMENTS.add, STATEMENTS.forget, STATEMENTS.expire].map(flat),
  );
});

test('the tables have the agreed columns and no other', () => {
  const sql = readFileSync(new URL('../sql/001_init.sql', import.meta.url), 'utf-8');
  const columns = (table: string) =>
    new RegExp(`CREATE TABLE ${table} \\(\\n([\\s\\S]*?)\\n\\);`)
      .exec(sql)![1]
      .split('\n')
      .map((line) => line.trim().split(' ')[0])
      .filter((word) => word !== 'PRIMARY');

  assert.deepEqual(columns('usage_notes'), [
    'id_hash',
    'week',
    'version',
    'windows',
    'language',
    'features',
    'problems',
  ]);
  assert.deepEqual(columns('usage_totals'), ['week', 'version', 'field', 'value', 'count']);
});
