"""A damaged settings.json or app_state.db never stops the app and is never overwritten."""

import json
import sqlite3
import threading
from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path

import pytest
from structlog.testing import capture_logs

from backend.services import app_state, path_resolver, quarantine, settings_store
from backend.services.memories import user_store

GARBAGE = "壊れたファイル🌸".encode("utf-8") * 200


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setattr(quarantine, "_kinds", [])
    monkeypatch.setattr(settings_store, "_memory_only", {})
    monkeypatch.setattr(app_state, "_run_only", None)


def _kinds(client) -> list[str]:
    return client.get("/api/app-state/set-aside").json()["kinds"]


def _copies(folder: Path, name: str) -> list[Path]:
    return sorted(p for p in folder.iterdir() if p.name.startswith(f"{name}.corrupt-"))


# ── settings.json ────────────────────────────────────────────────────


@pytest.fixture
def settings(tmp_path, monkeypatch) -> Path:
    path = tmp_path / "settings.json"
    monkeypatch.setattr(settings_store, "get_settings_path", lambda: path)
    return path


@pytest.mark.parametrize(
    ("content", "reason"),
    [
        (b'{"output_dir": "D:/\xe6\x97', "not_json"),
        (b"", "not_json"),
        (b"\x00" * 64, "not_json"),
        (b"\xff\xfe\xfd", "not_json"),
        (b'["a", "list"]', "not_object"),
    ],
)
def test_damaged_settings_start_with_defaults(client, settings, content, reason):
    settings.write_bytes(content)
    with capture_logs() as logs:
        response = client.get("/api/settings")
    assert response.status_code == 200
    assert response.json()["is_configured"] is False
    (copy,) = _copies(settings.parent, "settings.json")
    assert copy.read_bytes() == content
    (event,) = [e for e in logs if e["event"] == "settings_unreadable"]
    assert (event["reason"], event["outcome"]) == (reason, "set_aside")
    assert client.get("/api/app-state/set-aside").json() == {"kinds": ["settings"]}


@pytest.mark.asyncio
async def test_a_change_after_damage_is_saved_beside_the_kept_copy(settings):
    settings.write_text("{broken", encoding="utf-8")
    await settings_store.update_config(lambda c: c.update(user_nickname="花🌸"))
    saved = json.loads(settings.read_text(encoding="utf-8"))
    assert saved["user_nickname"] == "花🌸"
    (copy,) = _copies(settings.parent, "settings.json")
    assert copy.read_text(encoding="utf-8") == "{broken"


@pytest.mark.asyncio
async def test_settings_that_cannot_be_set_aside_live_in_memory(settings, monkeypatch):
    settings.write_text("{broken", encoding="utf-8")
    monkeypatch.setattr(settings_store, "set_aside", lambda *a, **k: None)
    await settings_store.update_config(lambda c: c.update(user_nickname="花🌸"))
    assert (await settings_store.load_config())["user_nickname"] == "花🌸"
    assert settings_store.update_raw_sync(settings, {"window": {}}) is False
    assert (await settings_store.load_config())["user_nickname"] == "花🌸"
    assert settings.read_text(encoding="utf-8") == "{broken"
    assert [p.name for p in settings.parent.iterdir()] == ["settings.json"]


def test_the_settings_notice_stays_across_restarts_until_dismissed(
    client, settings, monkeypatch
):
    settings.write_text("{broken", encoding="utf-8")
    settings_store.read_config_sync()
    # Closing the window writes a healthy file; the next run starts without memory.
    assert settings_store.update_raw_sync(settings, {"window": {"width": 900}})
    monkeypatch.setattr(quarantine, "_kinds", [])
    assert _kinds(client) == ["settings"]

    response = client.post(
        "/api/app-state/set-aside/dismiss", json={"kinds": ["settings"]}
    )
    assert response.status_code == 200
    assert _kinds(client) == []


def test_a_dismissal_that_cannot_be_kept_says_so(client, settings, monkeypatch):
    settings.write_text("{broken", encoding="utf-8")
    settings_store.read_config_sync()

    def refuse():
        raise PermissionError(13, "denied")

    monkeypatch.setattr(settings_store, "dismiss_set_aside_notice", refuse)
    response = client.post(
        "/api/app-state/set-aside/dismiss", json={"kinds": ["settings"]}
    )
    assert response.status_code == 503
    assert _kinds(client) == ["settings"]


@pytest.mark.asyncio
async def test_the_folder_of_in_memory_settings_is_the_folder_everywhere(
    settings, tmp_path, monkeypatch
):
    settings.write_text("{broken", encoding="utf-8")
    monkeypatch.setattr(settings_store, "set_aside", lambda *a, **k: None)
    chosen = tmp_path / "保存先🌸"
    default = tmp_path / "default"
    await settings_store.load_config()
    assert path_resolver.output_dir_from_settings(settings, default) == default
    await settings_store.update_config(lambda c: c.update(output_dir=str(chosen)))
    assert path_resolver.output_dir_from_settings(settings, default) == chosen
    assert quarantine.set_aside_kinds() == ["settings_run_only"]
    assert not settings_store.set_aside_notice_pending()


@pytest.mark.asyncio
async def test_in_memory_settings_are_saved_once_the_file_can_be_moved(
    settings, monkeypatch
):
    settings.write_text("{broken", encoding="utf-8")
    with monkeypatch.context() as held:
        held.setattr(settings_store, "set_aside", lambda *a, **k: None)
        await settings_store.update_config(lambda c: c.update(user_nickname="花🌸"))
    await settings_store.update_config(lambda c: c.update(close_to_tray=False))

    saved = json.loads(settings.read_text(encoding="utf-8"))
    assert (saved["user_nickname"], saved["close_to_tray"]) == ("花🌸", False)
    (copy,) = _copies(settings.parent, "settings.json")
    assert copy.read_text(encoding="utf-8") == "{broken"
    assert quarantine.set_aside_kinds() == ["settings"]
    assert settings_store.memory_only_settings(settings) is None


def test_settings_are_not_moved_without_their_marker(client, settings, monkeypatch):
    settings.write_text("{broken", encoding="utf-8")

    def refuse(_self, *_args, **_kwargs):
        raise OSError(28, "no space")

    with monkeypatch.context() as full, capture_logs() as logs:
        full.setattr(Path, "touch", refuse)
        settings_store.read_config_sync()
    assert settings.read_text(encoding="utf-8") == "{broken"
    assert _copies(settings.parent, "settings.json") == []
    assert _kinds(client) == ["settings_run_only"]
    assert "settings_notice_not_written" in {e["event"] for e in logs}
    assert str(settings.parent) not in repr(logs)

    # The next start, with room on the disk.
    monkeypatch.setattr(quarantine, "_kinds", [])
    monkeypatch.setattr(settings_store, "_memory_only", {})
    settings_store.read_config_sync()
    assert len(_copies(settings.parent, "settings.json")) == 1
    assert settings_store.set_aside_notice_pending()
    assert _kinds(client) == ["settings"]


def test_only_one_settings_line_at_a_time(client, settings, monkeypatch):
    settings.write_text("{broken", encoding="utf-8")
    settings_store.read_config_sync()  # an earlier start; its notice was not dismissed
    settings.write_text("{broken again", encoding="utf-8")
    monkeypatch.setattr(settings_store, "set_aside", lambda *a, **k: None)
    settings_store.read_config_sync()
    assert settings_store.set_aside_notice_pending()
    assert _kinds(client) == ["settings_run_only"]


@pytest.mark.asyncio
async def test_a_saved_folder_ends_the_settings_notice(settings, tmp_path):
    settings.write_text("{broken", encoding="utf-8")
    await settings_store.update_config(lambda c: c.update(close_to_tray=False))
    assert settings_store.set_aside_notice_pending()
    folder = str(tmp_path / "保存先🌸")
    await settings_store.update_config(lambda c: c.update(output_dir=folder))
    assert not settings_store.set_aside_notice_pending()
    assert quarantine.set_aside_kinds() == []


def test_a_byte_order_mark_is_not_damage(settings, tmp_path):
    folder = tmp_path / "保存先🌸"
    settings.write_text(json.dumps({"output_dir": str(folder)}), encoding="utf-8-sig")
    assert settings_store.read_config_sync()["output_dir"] == str(folder)
    assert path_resolver.output_dir_from_settings(settings, tmp_path) == folder
    assert _copies(settings.parent, "settings.json") == []


def test_settings_held_by_another_program_are_not_damage(settings, monkeypatch):
    settings.write_text('{"output_dir": "x"}', encoding="utf-8")

    def held(_path):
        raise PermissionError(13, "denied")

    monkeypatch.setattr(settings_store, "_open_json", held)
    with pytest.raises(PermissionError):
        settings_store.read_config_sync()
    assert [p.name for p in settings.parent.iterdir()] == ["settings.json"]
    assert quarantine.set_aside_kinds() == []


def test_settings_reach_the_disk_before_the_replace(settings, monkeypatch):
    order: list[str] = []
    real_replace = settings_store._replace_with_retry
    monkeypatch.setattr(settings_store.os, "fsync", lambda fd: order.append("fsync"))
    monkeypatch.setattr(
        settings_store,
        "_replace_with_retry",
        lambda src, dst: (order.append("replace"), real_replace(src, dst)),
    )
    settings_store._write_file(settings, {"a": 1})
    assert order == ["fsync", "replace"]


# ── app_state.db ─────────────────────────────────────────────────────


@pytest.fixture
def db(tmp_path, monkeypatch) -> Path:
    path = tmp_path / "app_state.db"
    monkeypatch.setattr(app_state, "_db_path", path)
    return path


def test_a_damaged_database_is_set_aside_with_its_sidecars(client, db, monkeypatch):
    db.write_bytes(GARBAGE)
    real_set_aside = app_state.set_aside

    def with_sidecars(path, **kwargs):
        # Written here: opening the file may remove stray sidecars.
        for suffix in ("-wal", "-shm"):
            path.with_name(path.name + suffix).write_bytes(suffix.encode())
        return real_set_aside(path, **kwargs)

    monkeypatch.setattr(app_state, "set_aside", with_sidecars)
    with capture_logs() as logs:
        app_state.init_db()

    copies = _copies(db.parent, "app_state.db")
    (copy,) = [p for p in copies if not p.name.endswith(("-wal", "-shm"))]
    assert copy.read_bytes() == GARBAGE
    for suffix in ("-wal", "-shm"):
        assert copy.with_name(copy.name + suffix).read_bytes() == suffix.encode()
    app_state.set_prefs({"language": "ja"})
    assert app_state.get_prefs() == {"language": "ja"}
    (event,) = [e for e in logs if e["event"] == "app_state_open_failed"]
    assert (event["outcome"], event["error_code"]) == ("set_aside", "SQLITE_NOTADB")
    assert str(db.parent) not in repr(logs)
    assert client.get("/api/app-state/set-aside").json() == {"kinds": ["app_state"]}


def test_the_app_starts_with_a_damaged_database(db):
    from fastapi.testclient import TestClient

    from backend.main import app
    from backend.services import desktop_bridge, shutdown_state

    db.write_bytes(GARBAGE)
    try:
        with TestClient(app) as started:
            assert started.get("/api/app-state/prefs").json() == {}
    finally:
        desktop_bridge.set_server_loop(None)
        shutdown_state.reset_for_tests()  # the lifespan's shutdown latches it


def _damage_table(db: Path, *tables: str) -> None:
    """Overwrite the first page of each table; the rest of the file stays readable."""
    with closing(sqlite3.connect(db)) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        roots = [
            c.execute(
                "SELECT rootpage FROM sqlite_master WHERE name=?", (table,)
            ).fetchone()[0]
            for table in tables
        ]
        (size,) = c.execute("PRAGMA page_size").fetchone()
    content = bytearray(db.read_bytes())
    for root in roots:
        content[(root - 1) * size : root * size] = b"\xff" * size
    db.write_bytes(content)


NOTE_DAY = date(2026, 1, 2)
NOW = datetime(2026, 1, 2, 3, 4, tzinfo=timezone.utc)


def _write_note(body: str, now: datetime = NOW) -> user_store.CapsuleNote:
    return user_store.add_note(
        "hinatazaka46",
        anchor_kind="day",
        anchor_date=NOTE_DAY,
        body=body,
        now=now,
    )


def test_a_damaged_preferences_page_is_damage_too(db):
    app_state.init_db()
    app_state.set_prefs({f"key{i}": "花🌸" * 20 for i in range(400)})
    _damage_table(db, "prefs")

    app_state.init_db()

    assert app_state.get_prefs() == {}
    # Nothing else was in the file, so nothing was carried over.
    assert quarantine.set_aside_kinds() == ["app_state"]


def test_the_readable_tables_are_carried_into_the_new_database(client, db):
    app_state.init_db()
    app_state.set_prefs({"language": "ja"})
    app_state.set_conversation("read_state_x", {"at": 1})
    note = _write_note("手紙を読んだ日🌸")
    _damage_table(db, "prefs")

    with capture_logs() as logs:
        app_state.init_db()

    assert user_store.notes_on_date("hinatazaka46", NOTE_DAY) == [note]
    assert app_state.get_conversation("read_state_x") == {"at": 1}
    # Set, or the page would post its old browser storage over the positions above.
    assert app_state.get_prefs() == {"_migrated": True}
    assert _kinds(client) == ["app_state_partial"]
    (event,) = [e for e in logs if e["event"] == "app_state_carried_over"]
    assert (event["rows"], event["left_behind"]) == (2, 1)
    (lost,) = [e for e in logs if e["event"] == "app_state_table_left_behind"]
    assert lost["table"] == "prefs"
    assert "手紙" not in repr(logs) and str(db.parent) not in repr(logs)
    # Only the kept copy remains: reading it left no file beside it.
    (copy,) = _copies(db.parent, "app_state.db")
    assert not copy.name.endswith(("-wal", "-shm"))
    # A new note does not take the number of an old one.
    assert _write_note("二通目").id > note.id


def test_a_damaged_notes_table_stays_in_the_kept_copy(db):
    app_state.init_db()
    app_state.set_conversation("read_state_x", {"at": 1})
    _write_note("手紙🌸")
    _damage_table(db, "prefs", "memories_capsule_notes")
    app_state.init_db()
    assert app_state.get_conversation("read_state_x") == {"at": 1}
    assert user_store.notes_on_date("hinatazaka46", NOTE_DAY) == []
    assert quarantine.set_aside_kinds() == ["app_state_partial"]


def test_a_database_carried_over_whole_gives_no_notice(client, db, monkeypatch):
    app_state.init_db()
    app_state.set_prefs({"language": "ja"})
    real = app_state._prepare_db
    failures = [sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_CORRUPT]

    def damaged_twice():
        if failures:
            exc = sqlite3.DatabaseError("malformed")
            exc.sqlite_errorcode = failures.pop()
            raise exc
        real()

    monkeypatch.setattr(app_state, "_prepare_db", damaged_twice)
    app_state.init_db()
    assert app_state.get_prefs() == {"language": "ja"}
    assert _kinds(client) == []


def test_files_that_cannot_move_together_all_stay(client, db, monkeypatch):
    db.write_bytes(GARBAGE)
    wal = db.with_name("app_state.db-wal")
    real_set_aside = app_state.set_aside
    real_rename = Path.rename

    def with_wal(path, **kwargs):
        wal.write_bytes(b"newest writes")
        return real_set_aside(path, **kwargs)

    def rename(self, target):
        if self == wal:
            raise PermissionError(13, "denied")
        return real_rename(self, target)

    monkeypatch.setattr(app_state, "set_aside", with_wal)
    monkeypatch.setattr(Path, "rename", rename)
    app_state.init_db()

    assert db.read_bytes() == GARBAGE
    assert wal.read_bytes() == b"newest writes"
    assert _copies(db.parent, "app_state.db") == []
    assert _kinds(client) == ["app_state_run_only"]


def test_a_note_that_would_be_lost_is_refused(client, db, monkeypatch):
    db.write_bytes(GARBAGE)
    monkeypatch.setattr(app_state, "set_aside", lambda *a, **k: None)
    app_state.init_db()
    with pytest.raises(sqlite3.Error):  # 503 store_unavailable in the API
        _write_note("手紙🌸")
    assert user_store.notes_on_date("hinatazaka46", NOTE_DAY) == []
    assert _kinds(client) == ["app_state_run_only"]


def test_two_threads_meeting_the_damaged_file_set_it_aside_once(db, monkeypatch):
    db.write_bytes(GARBAGE)
    both_failed = threading.Barrier(2, timeout=10)
    first_try = threading.local()
    real = app_state._prepare_db

    def prepare():
        try:
            real()
        except sqlite3.Error:
            if not getattr(first_try, "over", False):
                first_try.over = True
                both_failed.wait()
            raise

    monkeypatch.setattr(app_state, "_prepare_db", prepare)
    errors: list[BaseException] = []

    def start():
        try:
            app_state.init_db()
        except BaseException as e:  # reported by the assertion below
            errors.append(e)

    threads = [threading.Thread(target=start) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    assert errors == []
    assert len(_copies(db.parent, "app_state.db")) == 1
    app_state.set_prefs({"language": "ja"})
    assert app_state.get_prefs() == {"language": "ja"}


def test_a_database_that_cannot_be_set_aside_is_left_alone(db, monkeypatch):
    db.write_bytes(GARBAGE)
    monkeypatch.setattr(app_state, "set_aside", lambda *a, **k: None)
    with capture_logs() as logs:
        app_state.init_db()
    app_state.set_prefs({"language": "ja"})
    assert app_state.get_prefs() == {"language": "ja"}
    assert db.read_bytes() == GARBAGE
    (event,) = [e for e in logs if e["event"] == "app_state_open_failed"]
    assert event["outcome"] == "run_only"


def test_a_locked_database_is_not_damage_and_its_cause_is_logged(db, monkeypatch):
    app_state.init_db()

    def locked():
        exc = sqlite3.OperationalError("database is locked")
        exc.sqlite_errorcode = sqlite3.SQLITE_BUSY
        raise exc

    monkeypatch.setattr(app_state, "connect", locked)
    with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
        app_state.init_db()
    assert db.exists() and _copies(db.parent, "app_state.db") == []
    assert _failures(logs) == [("app_state_open_failed", "error")]
    (event,) = [e for e in logs if e["event"] == "app_state_open_failed"]
    assert event["error_type"] == "OperationalError"


def _use_step(monkeypatch, step) -> None:
    monkeypatch.setattr(app_state, "_MIGRATIONS", (step,))
    monkeypatch.setattr(app_state, "SCHEMA_VERSION", 1)


def _failures(logs) -> list[tuple[str, str]]:
    names = ("app_state_migrate", "app_state_open_failed")
    return [(e["event"], e["outcome"]) for e in logs if e["event"] in names]


def _full_disk(_c: sqlite3.Connection) -> None:
    exc = sqlite3.OperationalError("full")
    exc.sqlite_errorcode = sqlite3.SQLITE_FULL
    exc.sqlite_errorname = "SQLITE_FULL"
    raise exc


def test_a_failing_migration_step_leaves_one_record(db, monkeypatch):
    _use_step(monkeypatch, _full_disk)
    with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
        app_state.init_db()
    assert _failures(logs) == [("app_state_migrate", "error")]
    (event,) = [e for e in logs if e["event"] == "app_state_migrate"]
    assert (event["step"], event["error_code"]) == (1, "SQLITE_FULL")


def test_damage_met_by_a_migration_step_leaves_one_record(db, monkeypatch):
    tries = [1, 2]  # init_db tries the file twice before it is set aside

    def damaged(_c: sqlite3.Connection) -> None:
        if not tries:
            return  # the new file
        tries.pop()
        exc = sqlite3.DatabaseError("malformed")
        exc.sqlite_errorcode = sqlite3.SQLITE_CORRUPT
        raise exc

    _use_step(monkeypatch, damaged)
    monkeypatch.setattr(app_state, "_REQUIRED_SCHEMA", frozenset())
    with capture_logs() as logs:
        app_state.init_db()
    assert _failures(logs) == [
        ("app_state_open_failed", "set_aside"),
        ("app_state_migrate", "migrated"),
    ]


def test_a_step_that_fails_in_the_new_file_has_its_own_record(db, monkeypatch):
    db.write_bytes(GARBAGE)
    _use_step(monkeypatch, _full_disk)
    with capture_logs() as logs, pytest.raises(sqlite3.OperationalError):
        app_state.init_db()
    assert _failures(logs) == [
        ("app_state_open_failed", "set_aside"),
        ("app_state_migrate", "error"),
    ]


def test_a_healthy_database_and_no_damage_give_no_kinds(client, db):
    app_state.init_db()
    app_state.init_db()
    assert client.get("/api/app-state/set-aside").json() == {"kinds": []}
    assert _copies(db.parent, "app_state.db") == []


# ── an interrupted rescue ────────────────────────────────────────────


class _Stop(BaseException):
    """The app is ended here."""


def _restart(monkeypatch) -> None:
    monkeypatch.setattr(quarantine, "_kinds", [])
    monkeypatch.setattr(app_state, "_run_only", None)


def _note_file(db: Path) -> Path:
    return db.with_name("app_state.db.rescue.json")


def _stop(*_args, **_kwargs):
    raise _Stop


def _disk_error(code: int = sqlite3.SQLITE_FULL) -> sqlite3.OperationalError:
    exc = sqlite3.OperationalError("full")
    exc.sqlite_errorcode = code
    return exc


@pytest.fixture
def damaged_db(db) -> Path:
    """Unreadable preferences; one reading position and one note can be read."""
    app_state.init_db()
    app_state.set_prefs({"language": "ja"})
    app_state.set_conversation("read_state_x", {"at": 1})
    _write_note("手紙🌸")
    _damage_table(db, "prefs")
    return db


def _bodies() -> list[str]:
    return sorted(n.body for n in user_store.notes_on_date("hinatazaka46", NOTE_DAY))


def test_a_rescue_that_met_a_full_disk_is_finished_at_the_next_start(
    client, damaged_db, monkeypatch
):
    real = app_state._prepare_db

    def full_for_the_new_file():
        if not damaged_db.exists():
            raise _disk_error()
        real()

    with monkeypatch.context() as full:
        full.setattr(app_state, "_prepare_db", full_for_the_new_file)
        with pytest.raises(sqlite3.OperationalError):
            app_state.init_db()
    _restart(monkeypatch)
    app_state.init_db()

    assert _bodies() == ["手紙🌸"]
    assert app_state.get_conversation("read_state_x") == {"at": 1}
    assert _kinds(client) == ["app_state_partial"]


@pytest.mark.parametrize("stopped_in", ["_settle", "_move_sidecars", "_copy_table"])
def test_a_rescue_that_was_stopped_is_finished_at_the_next_start(
    client, damaged_db, monkeypatch, stopped_in
):
    with monkeypatch.context() as stopped:
        stopped.setattr(app_state, stopped_in, _stop)
        with pytest.raises(_Stop):
            app_state.init_db()
    _restart(monkeypatch)
    app_state.init_db()
    assert _bodies() == ["手紙🌸"]
    assert _kinds(client) == ["app_state_partial"]


def test_a_stop_before_the_move_leaves_nothing_owed(client, damaged_db, monkeypatch):
    with monkeypatch.context() as stopped:
        stopped.setattr(quarantine, "_rename", _stop)
        with pytest.raises(_Stop):
            app_state.init_db()
    assert _note_file(damaged_db).exists() and damaged_db.exists()
    _restart(monkeypatch)
    app_state.init_db()
    assert _bodies() == ["手紙🌸"]
    assert _kinds(client) == ["app_state_partial"]
    assert json.loads(_note_file(damaged_db).read_text(encoding="utf-8"))["owed"] == {}


def test_a_dismissed_rescue_notice_stays_away_after_a_restart(
    client, damaged_db, monkeypatch
):
    app_state.init_db()
    _restart(monkeypatch)
    app_state.init_db()  # the card was never seen: it is told again
    assert _kinds(client) == ["app_state_partial"]
    response = client.post(
        "/api/app-state/set-aside/dismiss", json={"kinds": ["app_state_partial"]}
    )
    assert response.status_code == 200
    _restart(monkeypatch)
    app_state.init_db()
    assert _kinds(client) == []
    assert not _note_file(damaged_db).exists()


def test_a_rescue_dismissal_that_cannot_be_kept_says_so(
    client, damaged_db, monkeypatch
):
    app_state.init_db()

    def refuse(_rescue):
        raise PermissionError(13, "denied")

    monkeypatch.setattr(app_state, "_store_rescue", refuse)
    response = client.post(
        "/api/app-state/set-aside/dismiss", json={"kinds": ["app_state_partial"]}
    )
    assert response.status_code == 503
    assert _kinds(client) == ["app_state_partial"]


@pytest.mark.parametrize("after_rows", [False, True])
def test_a_full_disk_during_the_copy_keeps_it_owed_and_newer_rows_win(
    client, damaged_db, monkeypatch, after_rows
):
    real = app_state._copy_table

    def full(old, new, table):
        if after_rows and table == "memories_capsule_notes":
            return real(old, new, table)
        raise _disk_error()

    with monkeypatch.context() as held, capture_logs() as logs:
        held.setattr(app_state, "_copy_table", full)
        app_state.init_db()
    (event,) = [e for e in logs if e["event"] == "app_state_carry_over_failed"]
    assert event["outcome"] == "retry"
    assert _bodies() == []  # nothing half done
    assert _kinds(client) == ["app_state"]

    # The app runs meanwhile. The new note takes the number of the old one.
    app_state.set_conversation("read_state_x", {"at": 9})
    app_state.set_prefs({"language": "en"})
    _write_note("あとで書いた手紙", now=datetime(2026, 1, 3, tzinfo=timezone.utc))
    client.post("/api/app-state/set-aside/dismiss", json={"kinds": ["app_state"]})

    _restart(monkeypatch)
    app_state.init_db()
    assert _bodies() == sorted(["手紙🌸", "あとで書いた手紙"])
    assert app_state.get_conversation("read_state_x") == {"at": 9}
    assert app_state.get_prefs()["language"] == "en"
    assert _kinds(client) == ["app_state_partial"]


def test_notes_with_taken_numbers_all_come_back(damaged_db, monkeypatch):
    with monkeypatch.context() as held:
        held.setattr(app_state, "_carry_over", lambda _kept: None)
        app_state.init_db()
    _write_note("新しい一通")
    (kept,) = _copies(damaged_db.parent, "app_state.db")
    with closing(sqlite3.connect(kept)) as c, c:
        for number in (2, 3):
            c.execute(
                "INSERT INTO memories_capsule_notes SELECT ?, service, anchor_kind, "
                "anchor_date, member_path, card_key, ?, created_at, updated_at "
                "FROM memories_capsule_notes WHERE id=1",
                (number, f"昔の手紙{number}"),
            )
        c.execute("UPDATE memories_capsule_notes SET created_at='2025-01-01'")
    _restart(monkeypatch)
    app_state.init_db()
    with closing(app_state.connect()) as c:
        bodies = {r[0] for r in c.execute("SELECT body FROM memories_capsule_notes")}
    assert bodies == {"新しい一通", "手紙🌸", "昔の手紙2", "昔の手紙3"}


def test_a_kept_copy_that_is_gone_never_stops_the_start(client, db, monkeypatch):
    db.write_bytes(GARBAGE)
    with monkeypatch.context() as stopped:
        stopped.setattr(app_state, "_settle", _stop)
        with pytest.raises(_Stop):
            app_state.init_db()
    for copy in _copies(db.parent, "app_state.db"):
        copy.unlink()
    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()
    (event,) = [e for e in logs if e["event"] == "app_state_rescue_copy_missing"]
    assert event["moved"] is True
    # Its own code: the other texts say the earlier file has been kept.
    assert _kinds(client) == ["app_state_copy_missing"]


def test_the_database_is_not_moved_without_its_rescue_note(
    client, damaged_db, monkeypatch
):
    before = damaged_db.read_bytes()

    def refuse(_fd):
        raise OSError(28, "no space")

    with monkeypatch.context() as full, capture_logs() as logs:
        full.setattr(app_state.os, "fsync", refuse)
        app_state.init_db()
    assert damaged_db.read_bytes() == before
    assert _copies(damaged_db.parent, "app_state.db") == []
    assert not _note_file(damaged_db).exists()
    assert _kinds(client) == ["app_state_run_only"]
    (event,) = [e for e in logs if e["event"] == "app_state_rescue_note_failed"]
    assert (event["op"], event["error_type"]) == ("owe", "OSError")
    assert str(damaged_db.parent) not in repr(logs)

    # The next start, with room on the disk.
    _restart(monkeypatch)
    app_state.init_db()
    assert _bodies() == ["手紙🌸"]
    assert _kinds(client) == ["app_state_partial"]


def test_a_gone_copy_is_not_told_when_another_one_came_back(
    client, damaged_db, monkeypatch
):
    with monkeypatch.context() as stopped:
        stopped.setattr(app_state, "_settle", _stop)
        with pytest.raises(_Stop):
            app_state.init_db()
    note = _note_file(damaged_db)
    data = json.loads(note.read_text(encoding="utf-8"))
    data["owed"] = {"app_state.db.corrupt-20250101T000000Z": True, **data["owed"]}
    note.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(app_state, "_carry_over", lambda _kept: (2, 0))
    _restart(monkeypatch)
    app_state.init_db()
    assert _kinds(client) == []


@pytest.mark.parametrize(
    "content", ["{broken", "[]", '{"owed": {"../else.db": true}}', '{"owed": []}']
)
def test_a_damaged_rescue_note_never_stops_the_start(db, content):
    app_state.init_db()
    app_state.set_prefs({"language": "ja"})
    _note_file(db).write_text(content, encoding="utf-8")
    app_state.init_db()
    assert app_state.get_prefs() == {"language": "ja"}
    (copy,) = _copies(db.parent, "app_state.db.rescue.json")
    assert copy.read_text(encoding="utf-8") == content


@pytest.mark.parametrize("notice", [["app_state"], {"app_state": 1}, 5])
def test_an_odd_notice_in_the_note_never_stops_the_start(client, db, notice):
    app_state.init_db()
    _note_file(db).write_text(
        json.dumps({"owed": {}, "notice": notice, "read": False}), encoding="utf-8"
    )
    app_state.init_db()
    assert _kinds(client) == []


def test_a_file_that_cannot_go_back_is_rescued_at_the_next_start(
    client, damaged_db, monkeypatch
):
    wal = damaged_db.with_name("app_state.db-wal")
    real_set_aside = app_state.set_aside
    real_rename = Path.rename

    def with_wal(path, **kwargs):
        wal.write_bytes(b"newest writes")
        return real_set_aside(path, **kwargs)

    def rename(self, target):
        if self == wal or ".corrupt-" in self.name:
            raise PermissionError(13, "denied")
        return real_rename(self, target)

    with monkeypatch.context() as held:
        held.setattr(app_state, "set_aside", with_wal)
        held.setattr(Path, "rename", rename)
        app_state.init_db()
    assert not damaged_db.exists() and wal.exists()
    assert _kinds(client) == ["app_state_run_only"]

    _restart(monkeypatch)
    app_state.init_db()
    assert _bodies() == ["手紙🌸"]
    assert _kinds(client) == ["app_state_partial"]
    # The newest writes went to the copy; the new database did not swallow them.
    (kept_wal,) = [
        p for p in _copies(damaged_db.parent, "app_state.db") if p.name.endswith("-wal")
    ]
    assert kept_wal.read_bytes() == b"newest writes"


def test_damage_that_passes_leaves_a_warning(db, monkeypatch):
    app_state.init_db()
    real = app_state._prepare_db
    failures = [_disk_error(sqlite3.SQLITE_CORRUPT)]
    failures[0].sqlite_errorname = "SQLITE_CORRUPT"

    def once():
        if failures:
            raise failures.pop()
        real()

    monkeypatch.setattr(app_state, "_prepare_db", once)
    with capture_logs() as logs:
        app_state.init_db()
    (event,) = [e for e in logs if e["event"] == "app_state_damage_passed"]
    assert (event["log_level"], event["error_code"]) == ("warning", "SQLITE_CORRUPT")
    assert _copies(db.parent, "app_state.db") == []


def test_a_lost_cache_is_logged_and_not_told(client, db, monkeypatch):
    app_state.init_db()
    app_state.set_prefs({"language": "ja"})
    real = app_state._prepare_db
    tries = [1, 2]

    def damaged_twice():
        if tries:
            tries.pop()
            raise _disk_error(sqlite3.SQLITE_CORRUPT)
        real()

    _damage_table(db, "translation_cache")
    monkeypatch.setattr(app_state, "_prepare_db", damaged_twice)
    with capture_logs() as logs:
        app_state.init_db()
    (lost,) = [e for e in logs if e["event"] == "app_state_table_left_behind"]
    assert lost["table"] == "translation_cache"
    assert app_state.get_prefs() == {"language": "ja"}
    assert _kinds(client) == []


def test_old_browser_storage_does_not_overwrite_carried_positions(client, damaged_db):
    app_state.init_db()
    response = client.post(
        "/api/app-state/migrate",
        json={"prefs": {}, "conversations": {"read_state_x": {"at": 0}}},
    )
    assert response.json() == {"migrated": True}
    assert app_state.get_conversation("read_state_x") == {"at": 1}


def test_no_copy_of_a_damaged_database_is_ever_removed(db, monkeypatch):
    for _ in range(7):
        _restart(monkeypatch)
        db.write_bytes(GARBAGE)
        app_state.init_db()
    copies = [
        p
        for p in _copies(db.parent, "app_state.db")
        if not p.name.endswith(("-wal", "-shm"))
    ]
    assert len(copies) == 7
    assert all(copy.read_bytes() == GARBAGE for copy in copies)


# ── a rescue put off to the next start ───────────────────────────────

BUNDLE = "sakadesk-app-state"


def _put_off(monkeypatch) -> None:
    """A readable database reported as damaged, whose copy has to wait."""
    real = app_state._prepare_db
    tries = [1, 2]

    def damaged_twice():
        if tries:
            tries.pop()
            raise _disk_error(sqlite3.SQLITE_CORRUPT)
        real()

    with monkeypatch.context() as held:
        held.setattr(app_state, "_prepare_db", damaged_twice)
        held.setattr(app_state, "_carry_over", lambda _kept: None)
        app_state.init_db()


@pytest.mark.parametrize(
    ("key", "newer", "kinds"),
    [
        (BUNDLE, {"favorites": []}, ["app_state_partial"]),
        (BUNDLE, {"favorites": ["花🌸"]}, []),
        ("memories_gacha_salt", {"favorites": []}, []),  # not the user's
    ],
)
def test_a_row_that_lost_to_a_newer_one_is_told(
    client, db, monkeypatch, key, newer, kinds
):
    app_state.init_db()
    app_state.set_prefs({key: {"favorites": ["花🌸"]}})
    _put_off(monkeypatch)
    assert _kinds(client) == ["app_state"]
    app_state.set_prefs({key: newer})

    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()
    assert app_state.get_prefs()[key] == newer
    assert _kinds(client) == kinds
    assert len(_copies(db.parent, "app_state.db")) == 1
    superseded = [e for e in logs if e["event"] == "app_state_rows_superseded"]
    assert [(e["table"], e["count"]) for e in superseded] == (
        [("prefs", 1)] if kinds else []
    )
    assert "花" not in repr(logs)


def _page_bundle(favourites: dict[str, list[str]], **changed) -> str:
    """The text the page saves under the bundle's key: the fields that ``partialize``
    in ``frontend/src/store/appStore.ts`` lists, written as ``JSON.stringify`` does."""
    room = {"path": "部屋/花🌸", "name": "花🌸", "isGroupChat": False}
    state = {
        "selectedServices": ["hinatazaka46"],
        "activeService": "hinatazaka46",
        "activeFeatures": {"hinatazaka46": "blogs"},
        "serviceOrder": ["hinatazaka46", "sakurazaka46", "nogizaka46"],
        "featureOrders": {},
        "favorites": favourites,
        "blogSelectionModes": {"hinatazaka46": "favorite"},
        "blogRecentPostsCache": {},
        "selectedConversations": {"hinatazaka46": room},
        "goldenFingerActive": False,
        "translationTargetLanguage": None,
        "translationGlobalMessages": False,
        "translationGlobalBlogs": False,
        "translationEnabled": False,
        "transcriptionEnabled": True,
        **changed,
    }
    bundle = {"state": state, "version": 4}
    return json.dumps(bundle, ensure_ascii=False, separators=(",", ":"))


def _save_bundle(client, favourites: dict[str, list[str]], **changed) -> None:
    """Save a bundle the way the page does."""
    text = _page_bundle(favourites, **changed)
    response = client.patch("/api/app-state/prefs", json={BUNDLE: text})
    assert response.status_code == 200


def _saved_bundle(client) -> dict:
    """The saved bundle, read the way the page does."""
    return json.loads(client.get("/api/app-state/prefs").json()[BUNDLE])


@pytest.mark.parametrize(
    ("old", "newer", "merged", "counts"),
    [
        (
            {"hinatazaka46": ["12", "7"], "sakurazaka46": ["3"]},
            {"hinatazaka46": ["7", "40"], "nogizaka46": ["9"]},
            {
                "hinatazaka46": ["7", "40", "12"],
                "nogizaka46": ["9"],
                "sakurazaka46": ["3"],
            },
            (2, 2),
        ),
        # Nothing to add: the newer bundle stays as it was saved.
        (
            {"hinatazaka46": ["7"], "sakurazaka46": []},
            {"hinatazaka46": ["7", "40"]},
            {"hinatazaka46": ["7", "40"]},
            (0, 0),
        ),
    ],
)
def test_the_old_favourite_members_join_a_newer_bundle(
    client, db, monkeypatch, old, newer, merged, counts
):
    app_state.init_db()
    _save_bundle(client, old)
    _put_off(monkeypatch)
    _save_bundle(client, newer)

    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()

    saved = _saved_bundle(client)
    # The newer ids first, then the old ones they lacked; no id twice.
    assert list(saved["state"]["favorites"].items()) == list(merged.items())
    assert saved == json.loads(_page_bundle(merged))
    # The two differed in nothing else: nothing was lost, so nothing is told.
    assert _kinds(client) == []
    assert [e for e in logs if e["event"] == "app_state_rows_superseded"] == []
    (event,) = [e for e in logs if e["event"] == "app_state_favourites_merged"]
    assert (event["services"], event["added"]) == counts
    assert "花" not in repr(logs)


def test_a_bundle_that_differs_elsewhere_too_is_merged_and_still_told(
    client, db, monkeypatch
):
    app_state.init_db()
    _save_bundle(client, {"hinatazaka46": ["12"]})
    _put_off(monkeypatch)
    # The newer bundle has no favourites, and two other fields differ as well.
    other = {"selectedConversations": {}, "blogSelectionModes": {}}
    _save_bundle(client, {}, **other)

    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()

    # The favourites are back. The rest of the older bundle is not, and that is told.
    merged = _page_bundle({"hinatazaka46": ["12"]}, **other)
    assert _saved_bundle(client) == json.loads(merged)
    assert _kinds(client) == ["app_state_partial"]
    superseded = [e for e in logs if e["event"] == "app_state_rows_superseded"]
    assert [(e["table"], e["count"]) for e in superseded] == [("prefs", 1)]
    (event,) = [e for e in logs if e["event"] == "app_state_favourites_merged"]
    assert (event["services"], event["added"]) == (1, 1)
    assert "花" not in repr(logs)


def _store_bundle_row(value: str) -> None:
    """Put ``value`` in the bundle's row as it is (``set_prefs`` would encode it)."""
    with closing(app_state.connect()) as c, c:
        c.execute("INSERT INTO prefs(key, value) VALUES(?, ?)", (BUNDLE, value))


def _stored_bundle_row() -> str:
    with closing(app_state.connect()) as c:
        row = c.execute("SELECT value FROM prefs WHERE key=?", (BUNDLE,)).fetchone()
    return row[0]


def _row(state: dict) -> str:
    """A row value as a save by the page leaves it: JSON text, encoded once more."""
    return json.dumps(json.dumps({"state": state, "version": 4}))


NOT_JSON = "{壊れた🌸"
OLD_TEXT = _page_bundle({"hinatazaka46": ["12"]})
OLD_ROW = json.dumps(OLD_TEXT)
NEWER_ROW = json.dumps(_page_bundle({"hinatazaka46": ["40"]}))


@pytest.mark.parametrize(
    ("old", "newer", "reason"),
    [
        pytest.param(NOT_JSON, NEWER_ROW, "old_not_bundle", id="old-not-json"),
        pytest.param(
            json.dumps(NOT_JSON), NEWER_ROW, "old_not_bundle", id="old-text-not-json"
        ),
        # The text itself, where a save leaves it encoded once more.
        pytest.param(OLD_TEXT, NEWER_ROW, "old_not_bundle", id="old-not-text"),
        pytest.param(OLD_ROW, _row({}), "new_not_bundle", id="new-no-favourites"),
        pytest.param(
            OLD_ROW,
            _row({"favorites": ["40"]}),
            "new_not_bundle",
            id="new-favourites-a-list",
        ),
        pytest.param(
            OLD_ROW,
            _row({"favorites": {"hinatazaka46": [40]}}),
            "new_not_bundle",
            id="new-id-a-number",
        ),
    ],
)
def test_a_row_that_is_not_the_pages_bundle_is_handled_as_before(
    client, db, monkeypatch, old, newer, reason
):
    app_state.init_db()
    _store_bundle_row(old)
    _put_off(monkeypatch)
    _store_bundle_row(newer)

    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()

    assert _stored_bundle_row() == newer
    assert _kinds(client) == ["app_state_partial"]
    superseded = [e for e in logs if e["event"] == "app_state_rows_superseded"]
    assert [(e["table"], e["count"]) for e in superseded] == [("prefs", 1)]
    (event,) = [e for e in logs if e["event"] == "app_state_favourites_not_merged"]
    assert event["reason"] == reason
    assert [e for e in logs if e["event"] == "app_state_favourites_merged"] == []
    assert "壊れた" not in repr(logs) and "花" not in repr(logs)


def test_a_merge_cut_short_by_a_full_disk_is_done_whole_at_the_next_start(
    client, db, monkeypatch
):
    app_state.init_db()
    _save_bundle(client, {"hinatazaka46": ["12"]})
    _put_off(monkeypatch)
    _save_bundle(client, {"hinatazaka46": ["40"]})
    real = app_state._copy_table

    def full_after_the_preferences(old, new, table):
        if table == "conversation_state":
            raise _disk_error()
        return real(old, new, table)

    _restart(monkeypatch)
    with monkeypatch.context() as held, capture_logs() as logs:
        held.setattr(app_state, "_copy_table", full_after_the_preferences)
        app_state.init_db()
    # Nothing half done, and nothing said about a merge that was taken back.
    assert _saved_bundle(client)["state"]["favorites"] == {"hinatazaka46": ["40"]}
    assert [e for e in logs if e["event"] == "app_state_favourites_merged"] == []

    _restart(monkeypatch)
    app_state.init_db()
    assert _saved_bundle(client)["state"]["favorites"] == {"hinatazaka46": ["40", "12"]}
    assert _kinds(client) == []


@pytest.mark.parametrize(
    ("note", "reasons"),
    [
        pytest.param("refused", ["already_merged"], id="note-not-written"),
        pytest.param("stopped", ["already_merged"], id="stopped-before-the-note"),
        pytest.param("written", [], id="note-written"),
    ],
)
def test_the_favourites_of_a_kept_copy_are_merged_once(
    client, db, monkeypatch, note, reasons
):
    app_state.init_db()
    _save_bundle(client, {"hinatazaka46": ["12", "7"]})
    _put_off(monkeypatch)
    _save_bundle(client, {"hinatazaka46": ["40"]})

    def refuse(_rescue):
        raise PermissionError(13, "denied")

    _restart(monkeypatch)
    with monkeypatch.context() as held:
        if note == "refused":
            held.setattr(app_state, "_store_rescue", refuse)
        if note == "stopped":
            held.setattr(app_state, "_write_rescue", _stop)
            with pytest.raises(_Stop):
                app_state.init_db()
        else:
            app_state.init_db()
    # The merge is in the database, whatever became of the note.
    merged = {"hinatazaka46": ["40", "12", "7"]}
    assert _saved_bundle(client)["state"]["favorites"] == merged
    assert _note_file(db).exists() == (note != "written")

    # One of the old favourites is taken out again before the next start.
    kept = {"hinatazaka46": ["40", "7"]}
    _save_bundle(client, kept)
    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()

    page = client.get("/api/app-state/prefs").json()
    assert json.loads(page[BUNDLE])["state"]["favorites"] == kept
    skipped = [e for e in logs if e["event"] == "app_state_favourites_not_merged"]
    assert [e["reason"] for e in skipped] == reasons
    assert [e for e in logs if e["event"] == "app_state_favourites_merged"] == []
    assert _kinds(client) == []
    assert not _note_file(db).exists()
    # What marks the copy is not among the page's preferences and holds no path.
    assert set(page) == {BUNDLE, "_migrated"}
    hidden = [key for key in app_state.get_prefs() if key not in page]
    assert all(app_state.is_internal_pref(key) for key in hidden)
    assert str(db.parent) not in repr(logs) + repr(hidden)


def test_a_bundle_copied_whole_is_not_merged_at_a_second_pass(client, db, monkeypatch):
    app_state.init_db()
    _save_bundle(client, {"hinatazaka46": ["12", "7"]})
    real_prepare = app_state._prepare_db
    real_store = app_state._store_rescue
    tries = [1, 2]

    def damaged_twice():
        if tries:
            tries.pop()
            raise _disk_error(sqlite3.SQLITE_CORRUPT)
        real_prepare()

    def refuse_the_last_note(rescue):
        if not rescue.owed:  # the note that says the copy is no longer owed
            raise PermissionError(13, "denied")
        real_store(rescue)

    with monkeypatch.context() as held:
        held.setattr(app_state, "_prepare_db", damaged_twice)
        held.setattr(app_state, "_store_rescue", refuse_the_last_note)
        app_state.init_db()
    # Rescued at once: the new database had no bundle, so the kept row was copied as
    # it is. The note still owes the copy.
    whole = {"hinatazaka46": ["12", "7"]}
    assert _saved_bundle(client)["state"]["favorites"] == whole
    assert len(json.loads(_note_file(db).read_text(encoding="utf-8"))["owed"]) == 1

    # One favourite is taken out before the next start.
    kept = {"hinatazaka46": ["12"]}
    _save_bundle(client, kept)
    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()

    assert _saved_bundle(client)["state"]["favorites"] == kept
    (event,) = [e for e in logs if e["event"] == "app_state_favourites_not_merged"]
    assert event["reason"] == "already_merged"
    assert [e for e in logs if e["event"] == "app_state_favourites_merged"] == []
    assert _kinds(client) == []
    assert not _note_file(db).exists()


def _bundle_with_half_a_pair(favourites: dict[str, list[str]]) -> str:
    """A page bundle with half of a surrogate pair in a room's name, which
    ``JSON.stringify`` writes as an escape (six characters)."""
    room = {"path": "部屋/花🌸", "name": "花HALF", "isGroupChat": False}
    text = _page_bundle(favourites, selectedConversations={"hinatazaka46": room})
    return text.replace("HALF", "\\ud83c")


def test_a_merged_bundle_with_half_a_surrogate_pair_is_still_served(
    client, db, monkeypatch
):
    app_state.init_db()
    old = _bundle_with_half_a_pair({"hinatazaka46": ["12"]})
    assert client.patch("/api/app-state/prefs", json={BUNDLE: old}).status_code == 200
    _put_off(monkeypatch)
    newer = _bundle_with_half_a_pair({"hinatazaka46": ["40"]})
    assert client.patch("/api/app-state/prefs", json={BUNDLE: newer}).status_code == 200

    _restart(monkeypatch)
    app_state.init_db()

    response = client.get("/api/app-state/prefs")
    assert response.status_code == 200
    saved = json.loads(response.json()[BUNDLE])
    merged = _bundle_with_half_a_pair({"hinatazaka46": ["40", "12"]})
    assert saved == json.loads(merged)
    room = saved["state"]["selectedConversations"]["hinatazaka46"]
    assert (room["path"], room["name"]) == ("部屋/花🌸", "花\ud83c")


def test_two_owed_copies_are_merged_in_one_start(client, db, monkeypatch):
    app_state.init_db()
    _save_bundle(client, {"hinatazaka46": ["1", "2"], "sakurazaka46": ["9"]})
    _put_off(monkeypatch)
    _save_bundle(client, {"hinatazaka46": ["2", "3"]})
    _restart(monkeypatch)
    _put_off(monkeypatch)
    _save_bundle(client, {"hinatazaka46": ["4", "2"]})
    owed = json.loads(_note_file(db).read_text(encoding="utf-8"))["owed"]
    assert len(owed) == 2

    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()

    # The newer bundle's ids, then the newest copy's, then the older copy's; each once.
    merged = {"hinatazaka46": ["4", "2", "3", "1"], "sakurazaka46": ["9"]}
    saved = _saved_bundle(client)
    assert list(saved["state"]["favorites"].items()) == list(merged.items())
    assert saved == json.loads(_page_bundle(merged))
    events = [e for e in logs if e["event"] == "app_state_favourites_merged"]
    assert [(e["services"], e["added"]) for e in events] == [(1, 1), (2, 2)]
    assert [e for e in logs if e["event"] == "app_state_favourites_not_merged"] == []
    assert _kinds(client) == []
    assert not _note_file(db).exists()


def test_the_dates_of_favourite_messages_are_not_merged(client, db, monkeypatch):
    earlier = datetime(2026, 1, 1, tzinfo=timezone.utc)
    later = datetime(2026, 1, 3, tzinfo=timezone.utc)
    app_state.init_db()
    app_state.record_favorite("hinatazaka46", 1, True, at=earlier)
    app_state.record_favorite("hinatazaka46", 2, True, at=earlier)
    _put_off(monkeypatch)
    app_state.record_favorite("hinatazaka46", 1, True, at=later)

    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()

    # The newer date wins and the older one counts as lost, as for every other row.
    assert app_state.favorited_at("hinatazaka46", [1, 2]) == {
        1: later.isoformat(),
        2: earlier.isoformat(),
    }
    assert _kinds(client) == ["app_state_partial"]
    superseded = [e for e in logs if e["event"] == "app_state_rows_superseded"]
    assert [(e["table"], e["count"]) for e in superseded] == [("favorite_log", 1)]


def test_old_browser_storage_waits_while_a_copy_is_owed(client, db, monkeypatch):
    app_state.init_db()
    app_state.set_conversation("read_state_x", {"at": 5})
    _put_off(monkeypatch)
    client.post(
        "/api/app-state/migrate",
        json={"prefs": {}, "conversations": {"read_state_x": {"at": 0}}},
    )
    assert app_state.get_all_conversations() == {}
    _restart(monkeypatch)
    app_state.init_db()
    assert app_state.get_conversation("read_state_x") == {"at": 5}
    assert _kinds(client) == []


def test_a_kept_file_held_for_a_moment_does_not_put_the_rescue_off(
    damaged_db, monkeypatch
):
    real = app_state.shutil.copyfile
    tries: list[int] = []

    def flaky(source, target):
        tries.append(1)
        if len(tries) < 3:
            raise PermissionError(13, "denied")
        return real(source, target)

    monkeypatch.setattr(app_state.shutil, "copyfile", flaky)
    monkeypatch.setattr(quarantine.time, "sleep", lambda _s: None)
    monkeypatch.setattr(quarantine.sys, "platform", "win32")
    app_state.init_db()
    assert _bodies() == ["手紙🌸"]
    assert quarantine.set_aside_kinds() == ["app_state_partial"]


def test_a_rescue_note_held_for_a_moment_is_still_written(db, monkeypatch):
    real = Path.replace
    tries: list[int] = []

    def flaky(self, target):
        tries.append(1)
        if len(tries) < 3:
            raise PermissionError(13, "denied")
        return real(self, target)

    monkeypatch.setattr(Path, "replace", flaky)
    monkeypatch.setattr(quarantine.time, "sleep", lambda _s: None)
    monkeypatch.setattr(quarantine.sys, "platform", "win32")
    app_state._store_rescue(app_state._Rescue(notice="app_state"))
    rescue = app_state._read_rescue()
    assert rescue is not None and rescue.notice == "app_state"


def _hold_note(monkeypatch) -> None:
    real = Path.read_text

    def held(self, *args, **kwargs):
        if self.name == "app_state.db.rescue.json":
            raise PermissionError(13, "denied")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", held)


def test_a_note_that_cannot_be_opened_is_never_replaced(
    client, damaged_db, monkeypatch
):
    note = _note_file(damaged_db)
    said = json.dumps({"owed": {}, "notice": "app_state_partial", "read": False})
    note.write_text(said, encoding="utf-8")
    before = damaged_db.read_bytes()
    with monkeypatch.context() as held:
        _hold_note(held)
        app_state.init_db()
        assert _kinds(client) == ["app_state_run_only"]
    assert note.read_text(encoding="utf-8") == said
    assert damaged_db.read_bytes() == before
    assert _copies(damaged_db.parent, "app_state.db") == []

    _restart(monkeypatch)
    app_state.init_db()
    assert _bodies() == ["手紙🌸"]


def test_a_missing_database_with_a_note_that_cannot_be_opened_waits(
    client, damaged_db, monkeypatch
):
    with monkeypatch.context() as stopped:
        stopped.setattr(app_state, "_move_sidecars", _stop)
        with pytest.raises(_Stop):
            app_state.init_db()
    _restart(monkeypatch)
    with monkeypatch.context() as held:
        _hold_note(held)
        app_state.init_db()
    assert not damaged_db.exists()
    assert _kinds(client) == ["app_state_run_only"]
    _restart(monkeypatch)
    app_state.init_db()
    assert _bodies() == ["手紙🌸"]


def test_a_notes_table_without_ids_is_left_behind(client, damaged_db, monkeypatch):
    with monkeypatch.context() as stopped:
        stopped.setattr(app_state, "_settle", _stop)
        with pytest.raises(_Stop):
            app_state.init_db()
    (kept,) = _copies(damaged_db.parent, "app_state.db")
    with closing(sqlite3.connect(kept)) as c, c:
        c.execute("DROP TABLE memories_capsule_notes")
        c.execute("CREATE TABLE memories_capsule_notes (body TEXT)")
    _restart(monkeypatch)
    with capture_logs() as logs:
        app_state.init_db()
    lost = {e["table"] for e in logs if e["event"] == "app_state_table_left_behind"}
    assert lost == {"memories_capsule_notes", "prefs"}
    assert app_state.get_conversation("read_state_x") == {"at": 1}
    assert _kinds(client) == ["app_state_partial"]
