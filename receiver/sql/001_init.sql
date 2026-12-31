-- PostgreSQL. Not yet run against a real database; see ../README.md.

-- One row for each note, kept until 90 days after its week has ended. There is
-- no time of arrival and nothing about the sender, and none may be added.
CREATE TABLE usage_notes (
  id_hash text PRIMARY KEY,               -- SHA-256 of the note's number, hex
  week text COLLATE "C" NOT NULL,         -- 2026-W53; compared as text
  version text NOT NULL,
  windows text NOT NULL,
  language text NOT NULL,
  features jsonb NOT NULL,
  problems jsonb NOT NULL
);

CREATE INDEX usage_notes_week ON usage_notes (week);

-- How many notes of a week and version held each value. Kept after the notes
-- are gone. A row whose count is 0 means the same as no row.
CREATE TABLE usage_totals (
  week text COLLATE "C" NOT NULL,
  version text NOT NULL,
  field text NOT NULL,
  value text NOT NULL,
  count bigint NOT NULL CHECK (count >= 0),
  PRIMARY KEY (week, version, field, value)
);
