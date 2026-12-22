# backend/tests/test_app_state_migrations.py
"""Versioned ``app_state`` migrations (``PRAGMA user_version``)."""

from __future__ import annotations

import sqlite3
import threading
from contextlib import closing
from datetime import datetime, timezone

import pytest
from structlog.testing import capture_logs

from backend.services import app_state
from backend.services.memories import user_store

NEW_TABLES = {
    "memories_capsule_notes",
    "memories_cover_overrides",
    "memories_gacha_pulls",
    "memories_recap_choice",
}
NEW_INDEXES = {"memories_capsule_by_anchor", "memories_capsule_by_created"}
OLD_TABLES = {"prefs", "conversation_state", "translation_cache", "favorite_log"}

# The version-0 schema exactly as the pre-migration ``init_db`` created it.
_V0_SCHEMA = """
CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS conversation_state (path TEXT PRIMARY KEY, data TEXT);
CREATE TABLE IF NOT EXISTS translation_cache (
    k TEXT PRIMARY KEY, v TEXT, last_used REAL
);
CREATE TABLE IF NOT EXISTS favorite_log (
    service TEXT, message_id INTEGER, favorited_at TEXT,
    PRIMARY KEY(service, message_id)
);
"""


def _names(path, kind: str) -> set[str]:
    with closing(sqlite3.connect(path)) as c:
        rows = c.execute(
            "SELECT name FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%'",
            (kind,),
        ).fetchall()
    return {r[0] for r in rows}


def _version(path) -> int:
    with closing(sqlite3.connect(path)) as c:
        return int(c.execute("PRAGMA user_version").fetchone()[0])


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "app_state.db"
    app_state.set_db_path(path)
    return path


def test_schema_version_matches_step_count():
    assert app_state.SCHEMA_VERSION == len(app_state._MIGRATIONS) == 3
    assert NEW_TABLES | NEW_INDEXES <= app_state._REQUIRED_SCHEMA


def test_fresh_db_ends_at_current_version_with_all_tables(db):
    app_state.init_db()
    assert _version(db) == app_state.SCHEMA_VERSION == 3
    assert OLD_TABLES | NEW_TABLES <= _names(db, "table")
    assert NEW_INDEXES <= _names(db, "index")


def test_version0_db_keeps_rows_and_gains_tables(db):
    with closing(sqlite3.connect(db)) as c, c:
        c.executescript(_V0_SCHEMA)
        c.execute("INSERT INTO prefs VALUES('language', '\"ja\"')")
        c.execute("INSERT INTO favorite_log VALUES('hinatazaka46', 7, 't')")
        c.execute("INSERT INTO translation_cache VALUES('1:ja', 'こんにちは🌸', 1.0)")
    assert _version(db) == 0

    with capture_logs() as logs:
        app_state.init_db()

    assert _version(db) == 3
    assert NEW_TABLES <= _names(db, "table")
    assert app_state.get_prefs() == {"language": "ja"}
    assert app_state.favorited_at("hinatazaka46", [7]) == {7: "t"}
    assert app_state.get_translations(["1:ja"]) == {"1:ja": "こんにちは🌸"}
    migrated = [e for e in logs if e["event"] == "app_state_migrate"]
    assert migrated and migrated[-1]["from_version"] == 0
    assert migrated[-1]["to_version"] == 3
    assert migrated[-1]["steps"] == 3


def test_init_db_twice_is_a_noop(db):
    app_state.init_db()
    app_state.set_prefs({"k": 1})
    with capture_logs() as logs:
        app_state.init_db()
    assert _version(db) == 3
    assert app_state.get_prefs() == {"k": 1}
    events = [e for e in logs if e["event"] == "app_state_migrate"]
    assert events and events[-1]["outcome"] == "current"
    assert "steps" not in events[-1]


def test_dropped_table_at_current_version_heals(db):
    app_state.init_db()
    with closing(sqlite3.connect(db)) as c, c:
        c.execute("DROP TABLE memories_capsule_notes")
    assert _version(db) == 3
    with capture_logs() as logs:
        app_state.init_db()
    assert _version(db) == 3
    assert NEW_TABLES <= _names(db, "table")
    assert NEW_INDEXES <= _names(db, "index")
    events = [e for e in logs if e["event"] == "app_state_migrate"]
    assert events[-1]["outcome"] == "healed"
    assert events[-1]["missing"] == 3  # the table and its two indexes


def test_half_applied_step_at_old_version_heals(db):
    app_state.init_db()
    with closing(sqlite3.connect(db)) as c, c:
        c.execute("DROP TABLE memories_capsule_notes")
        c.execute("PRAGMA user_version = 0")
    app_state.init_db()
    assert _version(db) == 3
    assert NEW_TABLES <= _names(db, "table")
    assert NEW_INDEXES <= _names(db, "index")


def test_newer_version_db_is_left_untouched(db):
    """A DB written by a newer app (downgrade) is neither re-migrated nor lowered."""
    with closing(sqlite3.connect(db)) as c, c:
        c.executescript(_V0_SCHEMA)
        c.execute("PRAGMA user_version = 99")
    with capture_logs() as logs:
        app_state.init_db()
    assert _version(db) == 99
    assert not (NEW_TABLES & _names(db, "table"))
    events = [e for e in logs if e["event"] == "app_state_migrate"]
    assert events[-1]["outcome"] == "newer_schema"
    assert events[-1]["from_version"] == 99


def test_failing_step_rolls_back_and_reraises(db, monkeypatch):
    def boom(c: sqlite3.Connection) -> None:
        c.execute("CREATE TABLE half (x)")
        raise sqlite3.OperationalError("boom")

    monkeypatch.setattr(app_state, "_MIGRATIONS", (boom,))
    monkeypatch.setattr(app_state, "SCHEMA_VERSION", 1)
    with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
        app_state.init_db()
    assert _version(db) == 0
    assert "half" not in _names(db, "table")
    err = [e for e in logs if e.get("outcome") == "error"]
    assert err and err[-1]["error_type"] == "OperationalError"
    assert err[-1]["step"] == 1


def test_connect_alias_kept():
    assert app_state._connect is app_state.connect


def test_dropped_index_at_current_version_heals(db):
    app_state.init_db()
    with closing(sqlite3.connect(db)) as c, c:
        c.execute("DROP INDEX memories_capsule_by_created")
    with capture_logs() as logs:
        app_state.init_db()
    assert NEW_INDEXES <= _names(db, "index")
    events = [e for e in logs if e["event"] == "app_state_migrate"]
    assert events[-1]["outcome"] == "healed"


def test_begin_lock_failure_leaves_breadcrumb(db, monkeypatch):
    app_state.init_db()

    class LockedConn:
        def execute(self, sql, *a):
            raise sqlite3.OperationalError("database is locked")

        def rollback(self):
            pass

    with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
        app_state._migrate(LockedConn())  # type: ignore[arg-type]
    err = [e for e in logs if e.get("outcome") == "error"]
    assert err and err[-1]["step"] == 0
    assert err[-1]["error_type"] == "OperationalError"


def test_concurrent_first_start(db):
    n = 8
    barrier = threading.Barrier(n)
    errors: list[BaseException] = []

    def worker():
        barrier.wait()
        try:
            app_state.init_db()
        except BaseException as exc:  # noqa: BLE001 - collected for the assert
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert _version(db) == 3
    assert OLD_TABLES | NEW_TABLES <= _names(db, "table")
    assert NEW_INDEXES <= _names(db, "index")


def test_the_wal_switch_runs_under_the_process_lock(tmp_path, monkeypatch):
    """Concurrent first connections switching a fresh file to WAL failed at once with
    'database is locked' (SQLite does not busy-wait there): about 1 run in 100."""
    seen: list[bool] = []
    real_connect = sqlite3.connect

    class Spy:
        def __init__(self, conn):
            self._conn = conn

        def execute(self, sql, *args):
            if "journal_mode" in sql:
                seen.append(app_state._wal_lock.locked())
            return self._conn.execute(sql, *args)

        def close(self):
            self._conn.close()

    monkeypatch.setattr(
        app_state.sqlite3, "connect", lambda *a, **k: Spy(real_connect(*a, **k))
    )
    monkeypatch.setattr(app_state, "_db_path", tmp_path / "x.db")
    app_state.connect().close()
    assert seen == [True]


def test_recap_choice_table_is_keyed_by_service_person_year(db):
    app_state.init_db()
    with closing(sqlite3.connect(db)) as c:
        cols = [r[1] for r in c.execute("PRAGMA table_info(memories_recap_choice)")]
        pk = [
            r[1]
            for r in sorted(
                c.execute("PRAGMA table_info(memories_recap_choice)"),
                key=lambda r: r[5],
            )
            if r[5]
        ]
        sql = c.execute(
            "SELECT sql FROM sqlite_master WHERE name='memories_recap_choice'"
        ).fetchone()[0]
    assert cols == [
        "service",
        "person_key",
        "year",
        "photo_path",
        "photo_message_id",
        "sentence_path",
        "sentence_message_id",
        "sentence_text",
        "set_at",
    ]
    assert pk == ["service", "person_key", "year"]
    assert "WITHOUT ROWID" in sql


def test_version2_db_with_rows_upgrades_to_3_and_keeps_every_row(db):
    """A real 0.4.x database (version 2, holding rows) gains the choice table only."""
    rows = {
        "prefs": [("language", '"ja"'), ("theme", '"🌙"')],
        "favorite_log": [("hinatazaka46", 7, "2026-05-05T12:00:00Z")],
        "translation_cache": [("1:ja", "こんにちは🌸", 1.0)],
        "conversation_state": [("svc/messages/34 空野 ひかり", '{"read": 12}')],
        "memories_capsule_notes": [
            (
                1,
                "hinatazaka46",
                "day",
                "2026-03-02",
                "svc/messages/34 空野 ひかり/58 空野 ひかり",
                None,
                "また来年も🌸",
                "2026-03-02T12:00:00Z",
                "2026-03-02T12:00:00Z",
            )
        ],
        "memories_cover_overrides": [
            ("svc", "all", "2026-03", "messages/34/58", 41, "2026-03-03T00:00:00Z")
        ],
        "memories_gacha_pulls": [
            (
                "hinatazaka46",
                "2026-12-01",
                0,
                "messages/34/58",
                9,
                "sr",
                "star",
                "2026-12-01T00:00:00Z",
            )
        ],
        "memories_notify_log": [
            ("recap", "hinatazaka46", "58", "2025", "sent", "2026-01-02T00:00:00Z")
        ],
        "memories_card_baseline": [
            ("hinatazaka46", "58", '["anniv.years"]', "h1", "2026-07-24T00:00:00Z")
        ],
    }
    with closing(sqlite3.connect(db)) as c, c:
        c.executescript(_V0_SCHEMA)
        app_state._step1_memories_user_state(c)
        app_state._step2_memories_notify(c)
        for table, values in rows.items():
            marks = ",".join("?" * len(values[0]))
            c.executemany(f"INSERT INTO {table} VALUES({marks})", values)
        c.execute("PRAGMA user_version = 2")
    assert _version(db) == 2
    assert "memories_recap_choice" not in _names(db, "table")

    with capture_logs() as logs:
        app_state.init_db()

    assert _version(db) == 3
    with closing(sqlite3.connect(db)) as c:
        for table, values in rows.items():
            got = c.execute(f"SELECT * FROM {table}").fetchall()
            assert sorted(got) == sorted(values), table
        assert c.execute("SELECT COUNT(*) FROM memories_recap_choice").fetchone() == (
            0,
        )
    migrated = [e for e in logs if e["event"] == "app_state_migrate"]
    assert [(e["from_version"], e["to_version"], e["steps"]) for e in migrated] == [
        (2, 3, 1)
    ]
    # The new table starts empty and takes a row: no person-year has a choice yet.
    assert user_store.recap_choice("hinatazaka46", "k", 2026) is None
    user_store.set_recap_choice(
        "hinatazaka46",
        "k",
        2026,
        photo=("svc/messages/34/58", 41),
        sentence=None,
        now=datetime(2026, 12, 20, tzinfo=timezone.utc),
    )
    stored = user_store.recap_choice("hinatazaka46", "k", 2026)
    assert stored is not None and stored.photo == ("svc/messages/34/58", 41)
    assert stored.sentence is None
