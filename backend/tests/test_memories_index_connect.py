"""Index database connections (``index._connect``): the schema pass runs once per file."""

from __future__ import annotations

import contextlib
import os
import shutil
import sqlite3
import sys
from collections import Counter

import pytest
from structlog.testing import capture_logs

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


@pytest.fixture
def default_db(tmp_path, monkeypatch):
    """The index at the app's default path: no ``set_db_path``, the data folder
    from the environment, as ``platform.get_app_data_dir`` resolves it."""
    monkeypatch.setattr(mi, "_db_path", None)
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(tmp_path / "appdata"))
    return tmp_path / "appdata" / "memories_index.db"


# C functions of a connection that give up the interpreter lock
WATCHED = {"mkdir", "stat", "lstat", "connect", "scandir", "open"}


def watched_calls(fn):
    """``(fn(), {name: calls})`` of the :data:`WATCHED` C functions ``fn`` calls."""
    seen: Counter[str] = Counter()

    def profile(frame, event, arg):
        if event == "c_call" and getattr(arg, "__name__", "") in WATCHED:
            seen[arg.__name__] += 1

    before = sys.getprofile()
    sys.setprofile(profile)
    try:
        result = fn()
    finally:
        sys.setprofile(before)
    return result, dict(seen)


def database_file(conn):
    return conn.execute("PRAGMA database_list").fetchone()[2]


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


def test_a_schema_pass_that_fails_part_way_is_run_again(db, monkeypatch):
    with contextlib.closing(sqlite3.connect(db)) as conn, conn:
        conn.execute(OLD_FACTS)  # an older database: the pass has columns to add
    real = sqlite3.connect
    failed = []

    class FailingOnce(sqlite3.Connection):
        def execute(self, sql, parameters=(), /):
            if "table_info" in sql and not failed:
                failed.append(sql)
                raise sqlite3.OperationalError("disk I/O error")
            return super().execute(sql, parameters)

    monkeypatch.setattr(
        mi.sqlite3, "connect", lambda *a, **kw: real(*a, factory=FailingOnce, **kw)
    )
    with pytest.raises(sqlite3.OperationalError):
        mi._connect()
    assert len(failed) == 1 and db.stat().st_size > 0
    with contextlib.closing(mi._connect()) as conn:
        assert {"is_welcome", "is_qa"} <= columns(conn)
        assert "member_index" in tables(conn)


# --- the app's default path ---------------------------------------------------------


def test_a_bare_connection_at_the_default_path_is_one_stat_and_one_open(default_db):
    mi._connect().close()
    conn, calls = watched_calls(mi._connect)
    with contextlib.closing(conn):
        assert calls == {"stat": 1, "connect": 1}
        assert os.path.samefile(database_file(conn), default_db)


def test_a_bare_connection_at_a_set_path_is_one_stat_and_one_open(db):
    mi._connect().close()
    conn, calls = watched_calls(mi._connect)
    conn.close()
    assert calls == {"stat": 1, "connect": 1}


def test_the_default_path_follows_the_data_folder_of_the_environment(
    default_db, tmp_path, monkeypatch
):
    mi._connect().close()
    other = tmp_path / "other" / "memories_index.db"
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(other.parent))
    for _ in range(2):  # the schema pass, then a bare connection
        with contextlib.closing(mi._connect()) as conn:
            assert os.path.samefile(database_file(conn), other)
            assert "member_index" in tables(conn)
    monkeypatch.setenv("SAKADESK_DATA_DIR", str(default_db.parent))
    with contextlib.closing(mi._connect()) as conn:
        assert os.path.samefile(database_file(conn), default_db)


def test_a_set_path_wins_over_the_default_path(default_db, tmp_path):
    mi._connect().close()
    mi.set_db_path(tmp_path / "set.db")
    with contextlib.closing(mi._connect()) as conn:
        assert os.path.samefile(database_file(conn), tmp_path / "set.db")


def test_a_deleted_data_folder_comes_back_with_its_database(default_db):
    mi._connect().close()
    shutil.rmtree(default_db.parent)
    with contextlib.closing(mi._connect()) as conn:
        assert {"member_index", "message_facts"} <= tables(conn)
    assert default_db.exists()


@pytest.mark.parametrize("fixture", ["db", "default_db"])
def test_a_bare_open_that_fails_is_tried_again_with_the_schema_pass(
    fixture, request, monkeypatch, statements
):
    request.getfixturevalue(fixture)
    mi._connect().close()
    statements.clear()
    tracing = mi.sqlite3.connect
    opens = 0

    def failing_once(*a, **kw):
        nonlocal opens
        opens += 1
        if opens == 1:
            raise sqlite3.OperationalError("unable to open database file")
        return tracing(*a, **kw)

    monkeypatch.setattr(mi.sqlite3, "connect", failing_once)
    with capture_logs() as logs:
        with contextlib.closing(mi._connect()) as conn:
            assert "member_index" in tables(conn)
    assert opens == 2
    assert any("CREATE TABLE IF NOT EXISTS member_index" in s for s in statements)
    assert [e for e in logs if e["event"] == "memory_index_bare_open_failed"] == [
        {
            "event": "memory_index_bare_open_failed",
            "log_level": "warning",
            "error_type": "OperationalError",
        }
    ]


def schema_passes(logs):
    return [e for e in logs if e["event"] == "memory_index_schema_pass"]


def test_a_schema_pass_leaves_one_line_and_bare_opens_none(db):
    with capture_logs() as logs:
        mi._connect().close()
        mi._connect().close()
    assert schema_passes(logs) == [
        {"event": "memory_index_schema_pass", "log_level": "info", "reason": "first"}
    ]


def test_a_schema_pass_for_a_lost_database_says_the_file_changed(db):
    mi._connect().close()
    drop_files(db)
    with capture_logs() as logs:
        mi._connect().close()
        mi._connect().close()
    assert [e["reason"] for e in schema_passes(logs)] == ["file_changed"]


def test_a_schema_pass_after_a_failed_bare_open_says_so(db, monkeypatch):
    mi._connect().close()
    real = mi.sqlite3.connect
    opens = 0

    def failing_once(*a, **kw):
        nonlocal opens
        opens += 1
        if opens == 1:
            raise sqlite3.OperationalError("unable to open database file")
        return real(*a, **kw)

    monkeypatch.setattr(mi.sqlite3, "connect", failing_once)
    with capture_logs() as logs:
        mi._connect().close()
    assert [e["reason"] for e in schema_passes(logs)] == ["bare_open_failed"]


def _schema_dropped_in_place(db):
    """The schema gone from the same file (same device and inode): what a
    database written in place at the path looks like to the identity check."""
    with contextlib.closing(sqlite3.connect(db)) as raw:
        raw.executescript(
            "DROP TABLE member_index; DROP TABLE message_facts;"
            " CREATE TABLE keep_the_file_non_empty (x);"
        )


def test_a_bare_connection_without_its_schema_heals_in_process(db):
    """Every statement would fail (no such table) and nothing would be
    stored until a restart: the first failure forgets the file, and the
    next connection runs the schema pass again."""
    mi._connect().close()
    identity = mi._file_identity(db)
    _schema_dropped_in_place(db)
    assert mi._file_identity(db) == identity  # the identity check is fooled
    with capture_logs() as logs:
        with contextlib.closing(mi._connect()) as conn:
            with pytest.raises(sqlite3.OperationalError, match="no such table"):
                conn.execute("SELECT COUNT(*) FROM member_index").fetchone()
        with contextlib.closing(mi._connect()) as conn:
            assert conn.execute("SELECT COUNT(*) FROM member_index").fetchone() == (0,)
        mi._connect().close()  # bare again
    assert [e["reason"] for e in schema_passes(logs)] == ["schema_missing"]
    (lost,) = [e for e in logs if e["event"] == "memory_index_schema_lost"]
    assert lost["log_level"] == "info"


def test_another_failed_statement_keeps_the_bare_connection(db):
    """Only a missing table says the schema is gone."""
    mi._connect().close()
    with capture_logs() as logs:
        with contextlib.closing(mi._connect()) as conn:
            with pytest.raises(sqlite3.OperationalError):
                conn.execute("SELECT no_such_column FROM member_index")
        mi._connect().close()
    assert schema_passes(logs) == []
