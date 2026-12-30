/**
 * Where notes and weekly totals are kept. A note is known only by the SHA-256 of
 * its number. A stored note has no time and nothing about who sent it.
 */

import type { Note } from './validate.ts';

export interface Store {
  /**
   * Keeps the note and adds it to the totals, in one step. `false`, and nothing
   * changes, when a note with this hash is already there.
   */
  add(idHash: string, note: Note): Promise<boolean>;
  /**
   * Deletes these notes and, in the same step, takes those of week `oldestKept`
   * or later out of the totals. An older one is past its time: its totals stay.
   */
  forget(idHashes: string[], oldestKept: string): Promise<void>;
  /** Deletes the notes of weeks before `oldestKept`. The totals stay. */
  expire(oldestKept: string): Promise<void>;
}

export type TotalField = 'windows' | 'language' | 'features' | 'problems';

export interface Total {
  week: string;
  version: string;
  field: TotalField;
  value: string;
  count: number;
}

export interface MemoryStore extends Store {
  notes(): Array<Note & { idHash: string }>;
  totals(): Total[];
}

function partsOf(note: Note): Array<[TotalField, string]> {
  return [
    ['windows', note.windows],
    ['language', note.language],
    ...note.features.map((value): [TotalField, string] => ['features', value]),
    ...note.problems.map((value): [TotalField, string] => ['problems', value]),
  ];
}

/** For tests and trials: everything is lost when the process ends. */
export function memoryStore(): MemoryStore {
  const notes = new Map<string, Note>();
  const totals = new Map<string, Total>();

  function count(note: Note, change: 1 | -1): void {
    const { week, version } = note;
    for (const [field, value] of partsOf(note)) {
      const key = JSON.stringify([week, version, field, value]);
      const total = totals.get(key) ?? { week, version, field, value, count: 0 };
      total.count += change;
      if (total.count > 0) totals.set(key, total);
      else totals.delete(key);
    }
  }

  return {
    async add(idHash, note) {
      if (notes.has(idHash)) return false;
      notes.set(idHash, structuredClone(note));
      count(note, 1);
      return true;
    },
    async forget(idHashes, oldestKept) {
      for (const idHash of idHashes) {
        const note = notes.get(idHash);
        if (!note) continue;
        notes.delete(idHash);
        if (note.week >= oldestKept) count(note, -1);
      }
    },
    async expire(oldestKept) {
      for (const [idHash, note] of notes) if (note.week < oldestKept) notes.delete(idHash);
    },
    notes: () => [...notes].map(([idHash, note]) => ({ idHash, ...structuredClone(note) })),
    totals: () => [...totals.values()].map((total) => ({ ...total })),
  };
}

/** Runs one statement with `$1`, `$2`... taken from `params`, and returns its rows. */
export type Query = (text: string, params: string[]) => Promise<unknown[]>;

/**
 * The statements are PostgreSQL's, for the tables of `sql/001_init.sql`. Each
 * call is one statement, so it happens as a whole or not at all. Lists are
 * passed as JSON text, so no driver has to convert an array.
 */
const ADD = `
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
RETURNING field`;

// Both statements lock the totals rows in the order of their key, so two that
// share rows are unlikely to wait for each other.
// Only the rows this statement itself deleted are subtracted, so two requests
// for the same number cannot subtract it twice.
const FORGET = `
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
  AND total.field = locked.field AND total.value = locked.value`;

const EXPIRE = `DELETE FROM usage_notes WHERE week < $1`;

export function sqlStore(query: Query): Store {
  return {
    async add(idHash, note) {
      const rows = await query(ADD, [
        idHash,
        note.week,
        note.version,
        note.windows,
        note.language,
        JSON.stringify(note.features),
        JSON.stringify(note.problems),
      ]);
      return rows.length > 0;
    },
    async forget(idHashes, oldestKept) {
      await query(FORGET, [JSON.stringify(idHashes), oldestKept]);
    },
    async expire(oldestKept) {
      await query(EXPIRE, [oldestKept]);
    },
  };
}
