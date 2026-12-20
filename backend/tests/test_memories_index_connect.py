"""Index database connections (``index._connect``): the schema pass runs once per file."""

from __future__ import annotations

import contextlib
import os
import sqlite3

import pytest

from backend.services.memories import index as mi

OLD_FACTS = (
    "CREATE TABLE message_facts (service_dir TEXT NOT NULL, member_dir TEXT "
    "NOT NULL, id INTEGER NOT NULL, ts_utc TEXT NOT NULL, jst_date TEXT NOT "
    "NULL, hour INTEGER NOT NULL, minute INTEGER NOT NULL, type TEXT NOT NULL,"
    " is_promo INTEGER NOT NULL, has_nickname INTEGER NOT NULL, greeting_mask"
    " INTEGER NOT NULL, chars INTEGER NOT NULL, importance INTEGER, "
    "photo_score INTEGER, burst_id INTEGER, caption_id INTEGER, favorited "
    "INTEGER NOT NULL, media_file TEXT, duration_s REAL, PRIMARY KEY("
    "service_dir, member_dir, id)) WITHOUT ROWID"
)


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "idx.db"
    mi.set_db_path(path)
    return path


@pytest.fixture
def statements(monkeypatch):
    """Every SQL statement run on the index connections opened from here on."""
    seen: list[str] = []
    real = sqlite3.connect

    def tracing(*a, **kw):
        conn = real(*a, **kw)
        conn.set_trace_callback(seen.append)
        return conn

    monkeypatch.setattr(mi.sqlite3, "connect", tracing)
    return seen


def drop_files(db):
    for path in db.parent.glob(db.name + "*"):  # the database, its -wal and -shm
        path.unlink()


def columns(conn):
    return {row[1] for row in conn.execute("PRAGMA table_info(message_facts)")}


def tables(conn):
    return {row[0] for row in conn.execute("SELECT name FROM sqlite_master")}


def test_the_first_connection_runs_the_schema_pass(db, statements):
    mi._connect().close()
    assert any("CREATE TABLE IF NOT EXISTS member_index" in s for s in statements)
    assert any("table_info(message_facts)" in s for s in statements)


def test_a_later_connection_runs_no_statement_of_its_own(db, statements):
    mi._connect().close()
    statements.clear()
    with contextlib.closing(mi._connect()) as conn:
        assert statements == []
        # what the schema pass set up is in force on the bare connection
        assert conn.execute("PRAGMA journal_mode").fetchone() == ("wal",)
        assert conn.execute("PRAGMA busy_timeout").fetchone() == (5000,)
        assert {"member_index", "message_facts", "message_facts_by_clock"} <= tables(
            conn
        )
        assert {"is_welcome", "is_qa"} <= columns(conn)


def test_each_database_file_gets_its_own_schema_pass(db, tmp_path):
    mi._connect().close()
    other = tmp_path / "other.db"
    mi.set_db_path(other)
    with contextlib.closing(mi._connect()) as conn:
        assert "member_index" in tables(conn)
    mi.set_db_path(db)
    with contextlib.closing(mi._connect()) as conn:
        assert "member_index" in tables(conn)


def test_a_deleted_database_gets_its_schema_back(db):
    mi._connect().close()
    drop_files(db)
    with contextlib.closing(mi._connect()) as conn:
        assert {"member_index", "message_facts"} <= tables(conn)
        assert conn.execute("PRAGMA journal_mode").fetchone() == ("wal",)


def test_an_emptied_database_file_gets_its_schema_back(db):
    mi._connect().close()
    with open(db, "wb"):  # the same file, cut to nothing
        pass
    with contextlib.closing(mi._connect()) as conn:
        assert {"member_index", "message_facts"} <= tables(conn)


def test_a_database_put_in_its_place_is_brought_up_to_date(db, tmp_path):
    mi._connect().close()
    older = tmp_path / "older.db"
    with contextlib.closing(sqlite3.connect(older)) as conn, conn:
        conn.execute(OLD_FACTS)
        conn.execute(
            "CREATE INDEX message_facts_by_date ON message_facts(service_dir, jst_date)"
        )
    drop_files(db)
    os.replace(older, db)
    with contextlib.closing(mi._connect()) as conn:
        assert {"is_welcome", "is_qa"} <= columns(conn)
        assert "message_facts_by_date" not in tables(conn)
        assert "member_index" in tables(conn)


def test_a_failed_schema_pass_is_tried_again(db, monkeypatch):
    real = sqlite3.connect
    calls = 0

    def failing_once(*a, **kw):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise sqlite3.OperationalError("unable to open database file")
        return real(*a, **kw)

    monkeypatch.setattr(mi.sqlite3, "connect", failing_once)
    with pytest.raises(sqlite3.OperationalError):
        mi._connect()
    with contextlib.closing(mi._connect()) as conn:
        assert "member_index" in tables(conn)
