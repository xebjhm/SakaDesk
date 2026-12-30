# backend/services/app_state.py
"""Port-independent app state (SQLite, WAL). Source of truth for state the
frontend used to keep in origin-scoped localStorage, and for the fan's own
Memories state (capsule notes, cover overrides, gacha pulls, the recap poster
choice). None of it ever goes into the archive.

Schema versions (``PRAGMA user_version``):

======= =================================================================
Version Change
======= =================================================================
0       Base tables created by ``init_db``: ``prefs``,
        ``conversation_state``, ``translation_cache``, ``favorite_log``.
1       Memories user state: ``memories_capsule_notes`` (+ two indexes),
        ``memories_cover_overrides``, ``memories_gacha_pulls``.
2       Memories notifications: ``memories_notify_log`` (the at-most-once
        ledger) and ``memories_card_baseline`` (foil-card diff baseline).
3       Memories recap poster choice: ``memories_recap_choice``.
======= =================================================================

Rule: **append a step, never edit one.** A new schema change is a new
function appended to ``_MIGRATIONS`` (``SCHEMA_VERSION`` follows its length)
and the tables / indexes it creates added to ``_REQUIRED_SCHEMA``. Every
step must be idempotent (``CREATE ... IF NOT EXISTS``): when a required
object is missing (half-applied or hand-damaged DB) ``_migrate`` re-runs
**all** steps from 1 to heal it. A future step that is not naturally
idempotent (e.g. ``ALTER TABLE ... ADD COLUMN``) must guard itself (check
``PRAGMA table_info`` first) or that re-run fails. Avoid SQL syntax newer than
the SQLite of the previous release: an older app reads such a schema as
``SQLITE_CORRUPT`` and would set a healthy file aside. Steps run inside one
``BEGIN IMMEDIATE`` transaction and must use ``Connection.execute``
(``executescript`` would commit mid-migration).

Prefs keys starting with ``memories_`` (``INTERNAL_PREF_PREFIX``) are
backend-internal (e.g. the gacha salt, the ``recap_opened`` markers, the marks
of merged favourites): the prefs API never returns or accepts them, and
``migrate_dump`` drops them.

A damaged file is never overwritten: ``init_db`` sets it aside with its ``-wal`` /
``-shm`` files (``quarantine.set_aside``) and starts a new one, into which every table
that can still be read is copied. The kind the user is told: ``app_state`` when none of
the user's own data could be copied, ``app_state_partial`` when some of it was left
behind or lost its place to a newer row with another value, none when all of it was
copied (a lost cache is only logged). If the files cannot be set aside together, they are
put back and this run uses a temporary database (kind ``app_state_run_only``) that
refuses capsule notes: a note must not be accepted and then lost. The app removes no
copy of the database that it set aside, however many there are (``keep=None``): one may
hold the fan's notes.

A rescue note, ``app_state.db.rescue.json``, is written before the file is moved; when
it cannot be written, or an older one cannot be opened, the file is not moved
(``app_state_run_only``). Its fields: ``owed`` (kept copies whose rows are not in the database yet, by file name, with
whether the move was seen to happen), ``notice`` (the kind to tell until the user
dismisses it) and ``read`` (the user has dismissed the notice about what is still owed).
``init_db`` finishes what is owed at the next start, so a full disk or a stop in the
middle loses nothing; rows written meanwhile win. One part of an older row is kept
beside a newer one: the favourite members in the page's saved bundle (the pref
``sakadesk-app-state``) are added to those of the newer bundle, and a bundle that
differs in nothing else does not count as having lost its place. A kept bundle is
added once: an internal pref written in the transaction of the merge marks it, so a
copy the note still names as owed after that does not bring back a member removed
since. While a copy is owed the new database has the ``_migrated`` pref, so the page
does not post old browser storage as newer rows.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import shutil
from collections.abc import Callable, Iterable
from contextlib import closing
from dataclasses import dataclass, field
from functools import partial
import sqlite3
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import structlog

from backend.services.platform import get_app_data_dir
from backend.services.quarantine import (
    SQLITE_SIDECARS,
    forget,
    remember,
    retry_held,
    set_aside,
)

logger = structlog.get_logger(__name__)

_db_path: Optional[Path] = None
_MAX_TRANSLATIONS = 50000

# This run's database folder when a damaged file could not be set aside, with the
# path it stands in for. Removed when the process ends.
_run_only: Optional[tuple[Path, tempfile.TemporaryDirectory[str]]] = None


def set_db_path(path: Path) -> None:
    global _db_path
    _db_path = path


def _file_path() -> Path:
    return _db_path or (get_app_data_dir() / "app_state.db")


def _path() -> Path:
    path = _file_path()
    if _run_only is not None and _run_only[0] == path:
        return Path(_run_only[1].name) / path.name
    return path


_wal_lock = threading.Lock()
"""One WAL switch at a time in this process (the single-instance guard covers other processes)."""


def connect() -> sqlite3.Connection:
    """New connection. Callers use ``with closing(connect()) as c, c:`` --
    the inner ``with`` commits (or rolls back) and ``closing`` releases the
    handle, which sqlite3's own context manager does not.

    The WAL switch runs under :data:`_wal_lock`: concurrent first connections
    switching a fresh file to WAL get "database is locked" at once (SQLite
    does not busy-wait there), which failed a concurrent first start about
    once in 100 runs. A connection that fails here is closed before the error
    is raised: Windows cannot rename a file that is still open."""
    conn = sqlite3.connect(_path())
    try:
        conn.execute("PRAGMA busy_timeout=5000")
        with _wal_lock:
            conn.execute("PRAGMA journal_mode=WAL")
    except BaseException:
        conn.close()
        raise
    return conn


# Kept for existing callers; new code uses :func:`connect`.
_connect = connect


def _step1_memories_user_state(c: sqlite3.Connection) -> None:
    """Version 1: Memories capsule notes, cover overrides and gacha pulls."""
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS memories_capsule_notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          service TEXT NOT NULL,
          anchor_kind TEXT NOT NULL CHECK (anchor_kind IN ('day','card')),
          anchor_date TEXT NOT NULL,
          member_path TEXT,
          card_key TEXT,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
        """
    )
    c.execute(
        "CREATE INDEX IF NOT EXISTS memories_capsule_by_anchor "
        "ON memories_capsule_notes(service, anchor_date)"
    )
    c.execute(
        "CREATE INDEX IF NOT EXISTS memories_capsule_by_created "
        "ON memories_capsule_notes(service, created_at)"
    )
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS memories_cover_overrides (
          service_dir TEXT NOT NULL, scope TEXT NOT NULL, month TEXT NOT NULL,
          room TEXT NOT NULL, message_id INTEGER NOT NULL, set_at TEXT NOT NULL,
          PRIMARY KEY (service_dir, scope, month)
        ) WITHOUT ROWID
        """
    )
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS memories_gacha_pulls (
          service TEXT NOT NULL, jst_date TEXT NOT NULL, pull_index INTEGER NOT NULL,
          room TEXT NOT NULL, message_id INTEGER NOT NULL,
          rarity TEXT NOT NULL CHECK (rarity IN ('n','r','sr')), reason TEXT NOT NULL,
          pulled_at TEXT NOT NULL,
          PRIMARY KEY (service, jst_date, pull_index)
        ) WITHOUT ROWID
        """
    )


def _step2_memories_notify(c: sqlite3.Connection) -> None:
    """Version 2: the Memories notify ledger and the card baseline.

    Both tables hold ids, codes and card keys only, never names or text.
    """
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS memories_notify_log (
          kind TEXT NOT NULL, service TEXT NOT NULL, subject TEXT NOT NULL,
          occasion TEXT NOT NULL,
          outcome TEXT NOT NULL,
          at TEXT NOT NULL,
          PRIMARY KEY (kind, service, subject, occasion)
        ) WITHOUT ROWID
        """
    )
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS memories_card_baseline (
          service TEXT NOT NULL, member_id TEXT NOT NULL,
          keys TEXT NOT NULL,
          data_hash TEXT NOT NULL,
          at TEXT NOT NULL,
          PRIMARY KEY (service, member_id)
        ) WITHOUT ROWID
        """
    )


def _step3_memories_recap_choice(c: sqlite3.Connection) -> None:
    """Version 3: the fan's recap poster choice (one row per person-year).

    The photo and the sentence are independent parts; a part is all-null when
    the fan kept the app's pick. ``person_key`` is ``people.person_key``.
    """
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS memories_recap_choice (
          service TEXT NOT NULL, person_key TEXT NOT NULL, year INTEGER NOT NULL,
          photo_path TEXT NULL, photo_message_id INTEGER NULL,
          sentence_path TEXT NULL, sentence_message_id INTEGER NULL,
          sentence_text TEXT NULL,
          set_at TEXT NOT NULL,
          PRIMARY KEY (service, person_key, year)
        ) WITHOUT ROWID
        """
    )


# Append-only: step N (1-based) brings the DB from version N-1 to N.
_MIGRATIONS: tuple[Callable[[sqlite3.Connection], None], ...] = (
    _step1_memories_user_state,
    _step2_memories_notify,
    _step3_memories_recap_choice,
)
SCHEMA_VERSION = len(_MIGRATIONS)
# Tables and indexes the migration steps create; a missing one after the
# pending steps ran (half-applied / hand-damaged DB) re-runs all steps.
_REQUIRED_SCHEMA: frozenset[str] = frozenset(
    {
        "memories_capsule_notes",
        "memories_cover_overrides",
        "memories_gacha_pulls",
        "memories_capsule_by_anchor",
        "memories_capsule_by_created",
        "memories_notify_log",
        "memories_card_baseline",
        "memories_recap_choice",
    }
)

INTERNAL_PREF_PREFIX = "memories_"


def is_internal_pref(key: str) -> bool:
    """True for backend-internal prefs keys the frontend must never see or set."""
    return key.startswith(INTERNAL_PREF_PREFIX)


def _missing_schema(c: sqlite3.Connection) -> int:
    present = {
        r[0]
        for r in c.execute(
            "SELECT name FROM sqlite_master WHERE type IN ('table','index')"
        ).fetchall()
    }
    return len(_REQUIRED_SCHEMA - present)


def _migrate(c: sqlite3.Connection) -> None:
    """Run pending steps in one ``BEGIN IMMEDIATE`` transaction.

    - ``user_version > SCHEMA_VERSION`` (a newer app wrote this DB): touch
      nothing, never lower the version.
    - otherwise run steps ``user_version+1 .. SCHEMA_VERSION``; then, if any
      ``_REQUIRED_SCHEMA`` object is still missing, re-run all steps (they
      are idempotent) to heal it; then set ``user_version``.
    - Any ``sqlite3.Error`` (including failing to take the lock) rolls
      everything back and is re-raised. It is logged here with its step, and
      marked so :func:`init_db` does not log it again; a damaged file is left
      for ``init_db`` to log, with what became of the file.
    """
    step = 0
    try:
        c.execute("BEGIN IMMEDIATE")
        current = int(c.execute("PRAGMA user_version").fetchone()[0])
        if current > SCHEMA_VERSION:
            c.rollback()
            logger.warning(
                "app_state_migrate",
                outcome="newer_schema",
                from_version=current,
                to_version=SCHEMA_VERSION,
            )
            return
        for step in range(current + 1, SCHEMA_VERSION + 1):
            _MIGRATIONS[step - 1](c)
        missing = _missing_schema(c)
        if missing:
            for step in range(1, SCHEMA_VERSION + 1):
                _MIGRATIONS[step - 1](c)
        if current == SCHEMA_VERSION and not missing:
            c.rollback()
            logger.debug("app_state_migrate", outcome="current", from_version=current)
            return
        c.execute(f"PRAGMA user_version = {int(SCHEMA_VERSION)}")
        c.commit()
    except sqlite3.Error as exc:
        c.rollback()
        if not _is_damage(exc):
            logger.error(
                "app_state_migrate",
                outcome="error",
                step=step,
                error_type=type(exc).__name__,
                error_code=getattr(exc, "sqlite_errorname", None),
            )
            exc.add_note(_MIGRATE_LOGGED)
        raise
    if missing:
        logger.warning(
            "app_state_migrate",
            outcome="healed",
            from_version=current,
            steps=SCHEMA_VERSION - current,
            missing=missing,
        )
    else:
        logger.info(
            "app_state_migrate",
            outcome="migrated",
            from_version=current,
            to_version=SCHEMA_VERSION,
            steps=SCHEMA_VERSION - current,
        )


# Note on an error whose own record :func:`_migrate` has written.
_MIGRATE_LOGGED = "logged as app_state_migrate"

_recover_lock = threading.Lock()
"""One recovery of a damaged file at a time, so a new file is never set aside."""

# Primary SQLite result codes that mean the file itself is damaged. A locked file, a
# full disk or a file that cannot be opened is none of these.
_DAMAGE_CODES = frozenset({sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB})


def _is_damage(exc: sqlite3.Error) -> bool:
    code = getattr(exc, "sqlite_errorcode", None)
    return code is not None and code & 0xFF in _DAMAGE_CODES


# Primary codes of a failure that is not about the kept copy's content (a full or held
# disk): the carry-over is tried again at the next start.
_PASSING_CODES = frozenset(
    {
        sqlite3.SQLITE_BUSY,
        sqlite3.SQLITE_LOCKED,
        sqlite3.SQLITE_FULL,
        sqlite3.SQLITE_IOERR,
        sqlite3.SQLITE_CANTOPEN,
        sqlite3.SQLITE_READONLY,
        sqlite3.SQLITE_PERM,
        sqlite3.SQLITE_NOMEM,
        sqlite3.SQLITE_INTERRUPT,
    }
)


def _is_passing(exc: OSError | sqlite3.Error) -> bool:
    if isinstance(exc, OSError):
        return True
    code = getattr(exc, "sqlite_errorcode", None)
    return code is not None and code & 0xFF in _PASSING_CODES


def _log_open_failed(exc: sqlite3.Error, outcome: str) -> None:
    if _MIGRATE_LOGGED in getattr(exc, "__notes__", ()):
        return  # one failure, one record: that one names the step
    logger.error(
        "app_state_open_failed",
        outcome=outcome,
        error_type=type(exc).__name__,
        error_code=getattr(exc, "sqlite_errorname", None),
    )


_NOTICE_KINDS = frozenset({"app_state", "app_state_partial", "app_state_copy_missing"})


@dataclass
class _Rescue:
    """The rescue note (see the module docstring)."""

    owed: dict[str, bool] = field(default_factory=dict)  # oldest first
    notice: Optional[str] = None
    read: bool = False

    def pending_kind(self) -> Optional[str]:
        """The kind to tell the user now."""
        if self.owed:
            return None if self.read else "app_state"
        return self.notice


def _rescue_path() -> Path:
    path = _file_path()
    return path.with_name(f"{path.name}.rescue.json")


def _parse_rescue(data: Any) -> Optional[_Rescue]:
    """The note in ``data``, or ``None`` when it is not one. Only names of this
    database's kept copies are accepted, never a path."""
    owed = data.get("owed") if isinstance(data, dict) else None
    if not isinstance(owed, dict):
        return None
    prefix = f"{_file_path().name}.corrupt-"
    for name, moved in owed.items():
        if not name.startswith(prefix) or "/" in name or "\\" in name:
            return None
        if not isinstance(moved, bool):
            return None
    notice = data.get("notice")
    return _Rescue(
        owed=owed,
        notice=notice if isinstance(notice, str) and notice in _NOTICE_KINDS else None,
        read=data.get("read") is True,
    )


def _read_rescue() -> Optional[_Rescue]:
    """The rescue note, empty when there is none. A damaged one is set aside.

    ``None`` when there is one that cannot be opened (or set aside): what it says is
    unknown, so the caller must not replace it or move the database. Never raises.
    """
    note = _rescue_path()
    try:
        text = retry_held(partial(note.read_text, encoding="utf-8"))
        rescue = _parse_rescue(json.loads(text))
    except FileNotFoundError:
        return _Rescue()
    except OSError as e:
        logger.warning(
            "app_state_rescue_note_failed", op="read", error_type=type(e).__name__
        )
        return None
    except ValueError:
        rescue = None
    if rescue is None:
        logger.error("app_state_rescue_note_unreadable")
        moved = set_aside(note, kind="app_state_rescue_note")
        return None if moved is None else _Rescue()
    return rescue


def _store_rescue(rescue: _Rescue) -> None:
    """Replace the note atomically, or remove it when it says nothing. Raises ``OSError``."""
    note = _rescue_path()
    if not rescue.owed and rescue.notice is None:
        retry_held(partial(note.unlink, missing_ok=True))
        return
    fresh = note.with_name(f"{note.name}.tmp")
    try:
        with open(fresh, "w", encoding="utf-8") as f:
            json.dump(
                {"owed": rescue.owed, "notice": rescue.notice, "read": rescue.read}, f
            )
            f.flush()
            os.fsync(f.fileno())
        retry_held(partial(fresh.replace, note))
    except OSError:
        try:
            fresh.unlink(missing_ok=True)
        except OSError:
            pass  # the next write replaces it
        raise


def _write_rescue(rescue: _Rescue) -> None:
    """:func:`_store_rescue` once the files are where they belong: a failure is logged,
    and the older note still on disk only makes the next start check again."""
    try:
        _store_rescue(rescue)
    except OSError as e:
        logger.error(
            "app_state_rescue_note_failed", op="write", error_type=type(e).__name__
        )


def dismiss_rescue_notice(kinds: Iterable[str]) -> None:
    """The user has read the notices of ``kinds``. A carry-over that is still owed stays
    owed. Blocking; raises ``OSError`` when that cannot be stored."""
    told = set(kinds)
    with _recover_lock:
        rescue = _read_rescue()
        if rescue is None:
            raise OSError("the rescue note cannot be opened")
        if rescue.pending_kind() not in told:
            return
        if rescue.owed:
            rescue.read = True
        else:
            rescue.notice = None
        _store_rescue(rescue)


def _is_run_only() -> bool:
    return _path() != _file_path()


def init_db() -> None:
    """Create the version-0 tables, apply pending migrations and check that the
    prefs and the conversation state can be read.

    A damaged file is set aside and a new one started, and a rescue that an earlier
    start did not finish is finished (see the module docstring). Every failure logs one
    record with the SQLite code: ``app_state_migrate`` for a migration that failed, else
    ``app_state_open_failed``. One that is not damage is raised and the file stays as
    it is.
    """
    with _recover_lock:
        if not _is_run_only() and not _finish_move(_read_rescue()):
            _switch_to_run_only()
    try:
        _prepare_db()
        with _recover_lock:
            _after_open()
        return
    except sqlite3.Error as exc:
        if not _is_damage(exc):
            _log_open_failed(exc, "error")
            raise
        first = exc
    with _recover_lock:
        try:
            _prepare_db()  # another thread may have started the new file already
            logger.warning(
                "app_state_damage_passed",
                error_type=type(first).__name__,
                error_code=getattr(first, "sqlite_errorname", None),
            )
            _after_open()
            return
        except sqlite3.Error as exc:
            if not _is_damage(exc):
                _log_open_failed(exc, "error")
                raise
            rescue = _read_rescue()
            if rescue is None:
                _switch_to_run_only()
            aside = rescue is not None and _set_file_aside(rescue)
            _log_open_failed(exc, "set_aside" if aside else "run_only")
        try:
            _prepare_db()
            if aside and rescue is not None:
                _settle(rescue)
            else:
                _refuse_notes()
        except sqlite3.Error as exc:
            _log_open_failed(exc, "error")
            raise


def _after_open() -> None:
    """What an opened database still needs. Called with :data:`_recover_lock` held."""
    if _is_run_only():
        _refuse_notes()
        return
    rescue = _read_rescue()
    if rescue is not None:
        _settle(rescue)


def _move_sidecars(kept: Path) -> list[tuple[Path, Path]]:
    """Move the sidecars at the database's own path to their kept copy, named after it
    so SQLite still finds them together. Returns the moves; on an ``OSError`` the moves
    made so far are put back first."""
    path = _file_path()
    moved: list[tuple[Path, Path]] = []
    try:
        for suffix in SQLITE_SIDECARS:
            sidecar = path.with_name(path.name + suffix)
            target = kept.with_name(kept.name + suffix)
            if sidecar.exists() and not target.exists():
                retry_held(partial(sidecar.rename, target))
                moved.append((sidecar, target))
    except OSError:
        for source, target in reversed(moved):
            retry_held(partial(target.rename, source))
        raise
    return moved


def _finish_move(rescue: Optional[_Rescue]) -> bool:
    """Finish a move that stopped between the database and its sidecars; return whether
    the database's own path may be opened. Without a database there, a note that cannot
    be read (``None``) may say that one was moved, so the answer is no.

    A ``-wal`` file left behind holds the newest writes, and SQLite would delete it when
    it creates a new database there.
    """
    path = _file_path()
    if path.exists():
        return True
    if rescue is None:
        return False
    if not rescue.owed:
        return True
    kept = path.with_name(list(rescue.owed)[-1])
    if not kept.exists():
        return True
    try:
        _move_sidecars(kept)
    except OSError as e:
        logger.error("app_state_sidecar_kept", error_type=type(e).__name__)
        return False
    return True


def _set_file_aside(rescue: _Rescue) -> bool:
    """Set the damaged file and its sidecars aside together and add the copy to
    ``rescue``; return whether the path is free for a new database.

    Nothing is moved unless the rescue note is on disk first: a new database without it
    would hide the old one without a word. When a file cannot be moved, the main one
    goes back (without it the ``-wal`` file is lost) and this run switches to a
    temporary database. If it cannot go back either, the copy stays owed and the next
    start finishes the move.
    """
    path = _file_path()
    noted: list[str] = []

    def owe(target: Path) -> None:
        was_read = rescue.read
        rescue.owed[target.name] = False
        rescue.read = False
        try:
            _store_rescue(rescue)
        except OSError as e:
            logger.error(
                "app_state_rescue_note_failed", op="owe", error_type=type(e).__name__
            )
            del rescue.owed[target.name]
            rescue.read = was_read
            raise  # set_aside then leaves the file where it is
        noted.append(target.name)

    kept = set_aside(
        path, kind="app_state", keep=None, spare=tuple(rescue.owed), before_move=owe
    )
    if kept is not None:
        rescue.owed[kept.name] = True
        try:
            _move_sidecars(kept)
        except OSError as e:
            logger.error("app_state_sidecar_kept", error_type=type(e).__name__)
        else:
            _write_rescue(rescue)
            return True
    if kept is None or _put_back(kept):
        for name in noted:
            rescue.owed.pop(name, None)
    if noted:
        _write_rescue(rescue)
    _switch_to_run_only()
    return False


def _put_back(kept: Path) -> bool:
    """Give the main file its own name again; return whether that worked. It stays with
    its copy's sidecars when one of those could not go back."""
    if any(kept.with_name(kept.name + s).exists() for s in SQLITE_SIDECARS):
        logger.error("app_state_put_back_failed", error_type=None)
        return False
    try:
        retry_held(partial(kept.rename, _file_path()))
    except OSError as e:
        logger.error("app_state_put_back_failed", error_type=type(e).__name__)
        return False
    return True


def _switch_to_run_only() -> None:
    """Use a temporary database for this run and leave the files where they are."""
    global _run_only
    # What an earlier start said is not true of this one.
    forget("app_state")
    forget("app_state_partial")
    forget("app_state_copy_missing")
    remember("app_state_run_only")
    folder = tempfile.TemporaryDirectory(
        prefix="sakadesk-state-", ignore_cleanup_errors=True
    )
    _run_only = (_file_path(), folder)


def _refuse_notes() -> None:
    """Make this run's temporary database refuse a capsule note, so saving one fails
    visibly (``sqlite3.IntegrityError``, 503 ``store_unavailable`` in the API)."""
    with closing(connect()) as c, c:
        c.execute(
            "CREATE TRIGGER IF NOT EXISTS run_only_refuses_notes "
            "BEFORE INSERT ON memories_capsule_notes "
            "BEGIN SELECT RAISE(ABORT, 'run_only'); END"
        )


# What is copied out of a damaged database, the fan's own words and choices first.
# The user is told about these; the tables below them are caches and bookkeeping.
_USER_TABLES = (
    "memories_capsule_notes",
    "memories_recap_choice",
    "memories_cover_overrides",
    "prefs",
    "conversation_state",
    "favorite_log",
    "memories_gacha_pulls",
)
_CARRIED_TABLES = (
    *_USER_TABLES,
    "memories_notify_log",
    "memories_card_baseline",
    "translation_cache",
)


def _settle(rescue: _Rescue) -> None:
    """Carry over what is still owed, record the result in the rescue note, and
    remember the kind the user is told. Called with :data:`_recover_lock` held."""
    if rescue.owed:
        copied = 0
        lost = 0
        missing = False
        # Newest copy first: a row that is already there wins.
        for name in reversed(list(rescue.owed)):
            kept = _file_path().with_name(name)
            try:
                there = kept.exists()
            except OSError:
                continue  # cannot be looked at now: still owed
            if not there:
                # Never moved (stopped just before), or removed since.
                moved = rescue.owed.pop(name)
                logger.warning("app_state_rescue_copy_missing", moved=moved)
                missing = missing or moved
                continue
            result = _carry_over(kept)
            if result is None:
                continue
            copied += result[0]
            lost += result[1]
            del rescue.owed[name]
        kind = None
        if lost:
            kind = "app_state_partial" if copied else "app_state"
        if kind == "app_state" and rescue.read:
            kind = None  # the same words were already read
        if copied and rescue.notice == "app_state_copy_missing":
            rescue.notice = None  # an earlier record did come back
        # The text says that nothing came back, so not when another copy did.
        gone = "app_state_copy_missing" if missing and not copied else None
        rescue.notice = kind or rescue.notice or gone
        if not rescue.owed:
            rescue.read = False
        else:
            _hold_browser_storage()
        _write_rescue(rescue)
        forget("app_state")
    pending = rescue.pending_kind()
    if pending is not None:
        remember(pending)


_SET_MIGRATED = (
    "INSERT INTO prefs(key, value) VALUES('_migrated', 'true') ON CONFLICT DO NOTHING"
)


def _hold_browser_storage() -> None:
    """Set ``_migrated`` while a copy is owed: positions the page posts from its old
    browser storage would count as newer than those still to come."""
    try:
        with closing(connect()) as c, c:
            c.execute(_SET_MIGRATED)
    except sqlite3.Error as exc:
        logger.warning(
            "app_state_browser_storage_not_held",
            error_type=type(exc).__name__,
            error_code=getattr(exc, "sqlite_errorname", None),
        )


def _carry_over(kept: Path) -> Optional[tuple[int, int]]:
    """Copy every table that can be read from the kept copy into the new database.

    Returns the user's rows that were read and the user's tables that were left behind
    or had rows that lost their place to a newer one with another value, or ``None`` when a full or held disk got in the way: nothing was copied then and the
    copy stays owed. All tables go in one transaction, so a stop leaves nothing half
    done; each is copied whole or left behind. The kept copy itself is never opened:
    SQLite would write to it. Logs ``app_state_carried_over`` (counts only),
    ``app_state_table_left_behind`` (table, error type and code),
    ``app_state_rows_superseded`` (table, count),
    ``app_state_favourites_merged`` (``services`` that gained a member and members
    ``added``, as counts; see :func:`_merge_favourites`) and
    ``app_state_carry_over_failed`` (``outcome=retry|unreadable``).
    """
    copied: dict[str, int] = {}
    left: set[str] = set()
    superseded: dict[str, int] = {}
    merged: Optional[tuple[int, int]] = None
    try:
        with tempfile.TemporaryDirectory(
            prefix="sakadesk-carry-", ignore_cleanup_errors=True
        ) as folder:
            work = Path(folder) / "state.db"
            # Moved a moment ago, so a scanner may be reading it right now.
            retry_held(partial(shutil.copyfile, kept, work))
            wal = kept.with_name(kept.name + "-wal")
            if wal.exists():
                work_wal = work.with_name(work.name + "-wal")
                retry_held(partial(shutil.copyfile, wal, work_wal))
            with closing(sqlite3.connect(work)) as old, closing(connect()) as new:
                present = {
                    r[0]
                    for r in old.execute(
                        "SELECT name FROM sqlite_master WHERE type='table' "
                        "AND name NOT LIKE 'sqlite_%'"
                    ).fetchall()
                }
                unknown = len(present.difference(_CARRIED_TABLES))
                with new:
                    new.execute("BEGIN IMMEDIATE")
                    for table in _CARRIED_TABLES:
                        if table not in present:
                            continue  # an older schema never had it
                        new.execute("SAVEPOINT carry")
                        try:
                            copied[table], lost, joined = _copy_table(old, new, table)
                            if lost:
                                superseded[table] = lost
                            if joined is not None:
                                merged = joined
                        except sqlite3.Error as exc:
                            if _is_passing(exc):
                                raise
                            new.execute("ROLLBACK TO carry")
                            left.add(table)
                            logger.warning(
                                "app_state_table_left_behind",
                                table=table,
                                error_type=type(exc).__name__,
                                error_code=getattr(exc, "sqlite_errorname", None),
                            )
                        new.execute("RELEASE carry")
                    if "prefs" in left and copied.get("conversation_state"):
                        # The flag was in prefs. Without it the page would post its old
                        # browser storage again, over the positions just copied.
                        new.execute(_SET_MIGRATED)
    except (OSError, sqlite3.Error) as exc:
        retry = _is_passing(exc)
        logger.warning(
            "app_state_carry_over_failed",
            outcome="retry" if retry else "unreadable",
            error_type=type(exc).__name__,
            error_code=getattr(exc, "sqlite_errorname", None),
        )
        return None if retry else (0, 1)
    for table, count in superseded.items():
        logger.warning("app_state_rows_superseded", table=table, count=count)
    if merged is not None:
        logger.info("app_state_favourites_merged", services=merged[0], added=merged[1])
    logger.info(
        "app_state_carried_over",
        rows=sum(copied.values()),
        left_behind=len(left) + unknown,
    )
    return (
        sum(copied.get(table, 0) for table in _USER_TABLES),
        len(left.union(superseded).intersection(_USER_TABLES)),
    )


def _copy_table(
    old: sqlite3.Connection, new: sqlite3.Connection, table: str
) -> tuple[int, int, Optional[tuple[int, int]]]:
    """Copy one table inside the caller's transaction; return how many rows were read,
    how many of the user's were superseded (:func:`_count_superseded`), and what
    :func:`_merge_favourites` returned (``None`` for every table but ``prefs``).

    A row whose key is taken is not copied: the one in the new database is newer. Of
    such a row only the favourite members in the page's bundle are kept, added to the
    newer row once (:func:`_merge_favourites`).
    ``ON CONFLICT DO NOTHING`` rather than ``INSERT OR IGNORE``, which would also drop
    a row that breaks another constraint without a word. Raises ``sqlite3.Error``.
    """
    info = new.execute(f"PRAGMA table_info({table})").fetchall()
    known = {r[1] for r in info}
    keys = [r[1] for r in info if r[5]]
    columns = [
        r[1]
        for r in old.execute(f"PRAGMA table_info({table})").fetchall()
        if r[1] in known
    ]
    if not set(keys) <= set(columns):
        raise sqlite3.DatabaseError("a key column is missing")  # a damaged schema
    names = ",".join(columns)
    rows = old.execute(f"SELECT {names} FROM {table}").fetchall()
    fresh = rows
    superseded = 0
    merged: Optional[tuple[int, int]] = None
    if table == _NOTES_TABLE:
        fresh = _renumber_notes(new, columns, rows)
    elif table in _USER_TABLES:
        newer = new.execute(f"SELECT {names} FROM {table}").fetchall()
        carried = [dict(zip(columns, r)) for r in rows]
        held = [dict(zip(columns, r)) for r in newer]
        superseded = _count_superseded(carried, held, keys)
        if table == "prefs":
            merged = _merge_favourites(new, carried, held)
    new.executemany(
        f"INSERT INTO {table}({names}) VALUES({','.join('?' * len(columns))}) "
        "ON CONFLICT DO NOTHING",
        fresh,
    )
    return len(rows), superseded, merged


def _count_superseded(
    rows: list[dict[str, Any]], newer: list[dict[str, Any]], keys: list[str]
) -> int:
    """How many of ``rows`` have their key taken by a row with another value.
    Backend-internal prefs are bookkeeping, not the user's, and do not count. Nor does
    the page's bundle when the two differ in their favourite members only: those are
    merged, or were before (:func:`_merge_favourites`)."""
    taken = {tuple(row[k] for k in keys): row for row in newer}
    count = 0
    for row in rows:
        other = taken.get(tuple(row[k] for k in keys))
        if other is None or other == row:
            continue
        if keys == ["key"] and is_internal_pref(str(row["key"])):
            continue
        if keys == ["key"] and _only_favourites_differ(row, other):
            continue
        count += 1
    return count


# The prefs key of the page's saved bundle (``name`` in frontend/src/store/appStore.ts).
_BUNDLE_KEY = "sakadesk-app-state"


def _read_bundle(value: Any) -> Optional[dict[str, Any]]:
    """The page's bundle in a ``prefs.value``, or ``None`` when it is not one.

    The page saves ``{"state": {"favorites": {service: [member id, ...]}, ...}, ...}``
    as JSON text, which :func:`set_prefs` encodes once more. A value of any other
    shape is not a bundle here. Never raises.
    """
    try:
        text = json.loads(value)
        bundle = json.loads(text) if isinstance(text, str) else None
    except (TypeError, ValueError, RecursionError):
        return None
    if not isinstance(bundle, dict):
        return None
    state = bundle.get("state")
    if not isinstance(state, dict):
        return None
    favourites = state.get("favorites")
    if not isinstance(favourites, dict):
        return None
    for ids in favourites.values():
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
            return None
    return bundle


def _only_favourites_differ(row: dict[str, Any], newer: dict[str, Any]) -> bool:
    """Whether both prefs rows hold the page's bundle (:func:`_read_bundle`) and the two
    bundles are equal apart from their favourite members."""
    if row["key"] != _BUNDLE_KEY:
        return False
    old, new = _read_bundle(row.get("value")), _read_bundle(newer.get("value"))
    if old is None or new is None:
        return False
    return _without_favourites(old) == _without_favourites(new)


def _without_favourites(bundle: dict[str, Any]) -> dict[str, Any]:
    state = {k: v for k, v in bundle["state"].items() if k != "favorites"}
    return {**bundle, "state": state}


# Internal prefs key that says the favourite members of one kept bundle are in this
# database: the prefix, then a digest of the kept row's value. It holds no file name.
_MERGED_PREF_PREFIX = f"{INTERNAL_PREF_PREFIX}favourites_merged:"
_SET_MERGED = (
    "INSERT INTO prefs(key, value) VALUES(?, 'true') ON CONFLICT(key) DO NOTHING"
)


def _merged_mark(value: Any) -> str:
    """The prefs key that marks a kept bundle row with this ``value`` as merged."""
    if not isinstance(value, bytes):
        value = str(value).encode("utf-8", "surrogatepass")
    return f"{_MERGED_PREF_PREFIX}{hashlib.sha256(value).hexdigest()[:32]}"


def _merge_favourites(
    new: sqlite3.Connection, rows: list[dict[str, Any]], newer: list[dict[str, Any]]
) -> Optional[tuple[int, int]]:
    """Add the favourite members of the page's bundle in ``rows`` (prefs rows of the
    kept copy) to the bundle in ``newer`` (those of ``new``), and store the result in
    ``new`` inside the caller's transaction.

    Per service the newer ids stay as they are and the old ids that are not among them
    follow, in their order; a service that only the old bundle has comes after the
    newer ones. Everything else in the newer bundle stays. Returns how many services
    gained an id and how many ids were added (the bundle is not rewritten when none
    was), or ``None`` when nothing was merged: one side has no bundle row, both rows
    are the same, the kept row was merged before, or a value is not a bundle
    (:func:`_read_bundle`).

    A kept row is merged once. Its mark (:func:`_merged_mark`, among ``newer`` when it
    is there) is written in the same transaction once its favourites are in ``new``:
    after the merge, and when its row is the one ``new`` has or gets
    (:func:`_copy_table` copies it when ``new`` has none). So a copy that is carried
    over a second time does not bring back a member removed since. Kept copies with
    the same row share one mark.

    Logs ``app_state_favourites_not_merged`` when two bundle rows that differ were not
    merged (``reason=already_merged``, or ``old_not_bundle|new_not_bundle``, which
    write no mark); the newer row then stays as it is. Raises ``sqlite3.Error``.
    """
    old_row = next((r for r in rows if r["key"] == _BUNDLE_KEY), None)
    new_row = next((r for r in newer if r["key"] == _BUNDLE_KEY), None)
    if old_row is None:
        return None
    mark = _merged_mark(old_row.get("value"))
    if new_row is None or old_row == new_row:
        new.execute(_SET_MERGED, (mark,))
        return None
    if any(r["key"] == mark for r in newer):
        logger.warning("app_state_favourites_not_merged", reason="already_merged")
        return None
    old_bundle = _read_bundle(old_row.get("value"))
    new_bundle = _read_bundle(new_row.get("value"))
    if old_bundle is None or new_bundle is None:
        logger.warning(
            "app_state_favourites_not_merged",
            reason="old_not_bundle" if old_bundle is None else "new_not_bundle",
        )
        return None
    favourites: dict[str, list[str]] = new_bundle["state"]["favorites"]
    services = added = 0
    for service, ids in old_bundle["state"]["favorites"].items():
        have = favourites.get(service, [])
        missing = [member for member in dict.fromkeys(ids) if member not in have]
        if missing:
            favourites[service] = [*have, *missing]
            services += 1
            added += len(missing)
    if added:
        # ASCII only (the default). The page writes half of a surrogate pair as an
        # escape; written raw here, the prefs could not be sent to the page.
        text = json.dumps(new_bundle, separators=(",", ":"))
        new.execute(
            "UPDATE prefs SET value=? WHERE key=?", (json.dumps(text), _BUNDLE_KEY)
        )
    new.execute(_SET_MERGED, (mark,))
    return services, added


_NOTES_TABLE = "memories_capsule_notes"
# What of a note never changes after it was written.
_NOTE_IDENTITY = (
    "service",
    "anchor_kind",
    "anchor_date",
    "member_path",
    "card_key",
    "created_at",
)


def _renumber_notes(
    new: sqlite3.Connection, columns: list[str], rows: list[tuple[Any, ...]]
) -> list[tuple[Any, ...]]:
    """The notes of ``rows`` that ``new`` does not have, without a number another note
    has: ids start again at 1 in a new database, so an equal id is not the same note."""
    identity = ",".join(_NOTE_IDENTITY)
    have = set(new.execute(f"SELECT {identity} FROM {_NOTES_TABLE}").fetchall())
    ids = {r[0] for r in new.execute(f"SELECT id FROM {_NOTES_TABLE}").fetchall()}
    out: list[tuple[Any, ...]] = []
    for row in rows:
        note = dict(zip(columns, row))
        if tuple(note.get(c) for c in _NOTE_IDENTITY) in have:
            continue
        if note.get("id") in ids:
            note["id"] = None  # SQLite gives the next free one
        out.append(tuple(note.values()))
    # Numbered ones first, so a number SQLite gives out is never one of theirs.
    index = columns.index("id")
    out.sort(key=lambda values: values[index] is None)
    return out


def _prepare_db() -> None:
    """One attempt of :func:`init_db` at the current path."""
    with closing(connect()) as c, c:
        c.executescript(
            """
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
        )
        _migrate(c)
        # The schema can be fine while a data page is not; these two are read at
        # every start, and without them no preference could be saved again.
        c.text_factory = bytes  # only whether it can be read, not what it says
        for table in ("prefs", "conversation_state"):
            for _ in c.execute(f"SELECT * FROM {table}"):
                pass


def record_favorite(
    service: str, message_id: int, is_favorite: bool, *, at: datetime | None = None
) -> None:
    """Record when a message was favourited (UTC ISO string).

    ``is_favorite`` in ``messages.json`` / the favourites API is the truth
    about WHETHER a message is favourited; ``favorite_log.favorited_at`` is
    only a hint about WHEN. Rows exist only for favourites toggled in this
    app since the log was added, so a missing row means "unknown time" (use
    the message time), never "not favourited".

    Re-favouriting upserts the timestamp; un-favouriting deletes the row.
    ``at`` defaults to the current UTC time. Blocking I/O: call via
    ``asyncio.to_thread`` from async handlers.
    """
    with closing(_connect()) as c, c:
        if not is_favorite:
            c.execute(
                "DELETE FROM favorite_log WHERE service=? AND message_id=?",
                (service, message_id),
            )
            return
        when = (at or datetime.now(timezone.utc)).astimezone(timezone.utc)
        c.execute(
            "INSERT INTO favorite_log(service,message_id,favorited_at) VALUES(?,?,?) "
            "ON CONFLICT(service,message_id) DO UPDATE SET favorited_at=excluded.favorited_at",
            (service, message_id, when.isoformat()),
        )


_IN_CHUNK = 500


def favorited_at(service: str, message_ids: list[int]) -> dict[int, str]:
    """Map of message_id -> UTC ISO favourite time, for the ids that are logged.

    A hint only: check ``is_favorite`` for whether a message is favourited.
    """
    if not message_ids:
        return {}
    out: dict[int, str] = {}
    with closing(_connect()) as c, c:
        # Chunked: SQLite caps bound variables per statement.
        for i in range(0, len(message_ids), _IN_CHUNK):
            chunk = message_ids[i : i + _IN_CHUNK]
            q = ",".join("?" * len(chunk))
            rows = c.execute(
                f"SELECT message_id, favorited_at FROM favorite_log "
                f"WHERE service=? AND message_id IN ({q})",
                [service, *chunk],
            ).fetchall()
            out.update((mid, ts) for mid, ts in rows)
    return out


# ---------------------------------------------------------------------------
# Memories notifications (M4): the at-most-once ledger and the card baseline.
# ---------------------------------------------------------------------------

# Ledger key: (kind, service, subject, occasion).
NotifyKey = tuple[str, str, str, str]

# ``skipped``: an occasion notify_content will never send (graduated, lapsed,
# no longer listed). A recap occasion whose year has no recap yet writes no
# row at all: it stays owed while its window is open.
NOTIFY_OUTCOMES: frozenset[str] = frozenset(
    {"pending", "sent", "failed", "suppressed", "empty", "skipped"}
)
# Rows that SakaDesk 0.5.0 wrote for a recap year without a recap at that
# tick. They never block: not "done", and a claim takes such a row over.
NOTIFY_OWED_LEGACY = "no_recap"
# Four bound variables per key; stays well under SQLite's variable cap.
_KEY_CHUNK = _IN_CHUNK // 4


def _utc_iso(at: datetime | None) -> str:
    return (at or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat()


def _check_outcome(outcome: str) -> None:
    if outcome not in NOTIFY_OUTCOMES:
        raise ValueError(f"unknown notify outcome: {outcome!r}")


def claim_memory_notification(
    kind: str,
    service: str,
    subject: str,
    occasion: str,
    outcome: str = "pending",
    *,
    at: datetime | None = None,
) -> bool:
    """Take an occasion in the ledger (one atomic upsert).

    Returns True when this call wrote the row: the occasion was free, or held
    only a :data:`NOTIFY_OWED_LEGACY` row, which is overwritten. Returns
    False when any other row already existed, whose outcome is left as it
    was. Being one statement, two concurrent claims of the same key never
    both return True. ``at`` defaults to now and is stored as a UTC ISO
    string. Raises ``ValueError`` for an outcome outside
    :data:`NOTIFY_OUTCOMES`.
    """
    _check_outcome(outcome)
    with closing(_connect()) as c, c:
        cur = c.execute(
            "INSERT INTO memories_notify_log"
            "(kind,service,subject,occasion,outcome,at) VALUES(?,?,?,?,?,?) "
            "ON CONFLICT(kind,service,subject,occasion) DO UPDATE SET "
            "outcome=excluded.outcome, at=excluded.at "
            "WHERE memories_notify_log.outcome=?",
            (
                kind,
                service,
                subject,
                occasion,
                outcome,
                _utc_iso(at),
                NOTIFY_OWED_LEGACY,
            ),
        )
        return cur.rowcount == 1


def finish_memory_notification(
    kind: str,
    service: str,
    subject: str,
    occasion: str,
    outcome: str,
    *,
    at: datetime | None = None,
) -> None:
    """Set the outcome (and ``at``, default now) of a claimed occasion.

    A key with no row is left absent. Raises ``ValueError`` for an outcome
    outside :data:`NOTIFY_OUTCOMES`.
    """
    _check_outcome(outcome)
    with closing(_connect()) as c, c:
        c.execute(
            "UPDATE memories_notify_log SET outcome=?, at=? "
            "WHERE kind=? AND service=? AND subject=? AND occasion=?",
            (outcome, _utc_iso(at), kind, service, subject, occasion),
        )


def memory_notifications_done(keys: list[NotifyKey]) -> set[NotifyKey]:
    """The subset of ``keys`` that already have a ledger row (any outcome
    but :data:`NOTIFY_OWED_LEGACY`, which leaves the occasion owed)."""
    unique = list(dict.fromkeys(keys))
    if not unique:
        return set()
    out: set[NotifyKey] = set()
    with closing(_connect()) as c, c:
        # Chunked: SQLite caps bound variables per statement.
        for i in range(0, len(unique), _KEY_CHUNK):
            chunk = unique[i : i + _KEY_CHUNK]
            values = ",".join(["(?,?,?,?)"] * len(chunk))
            rows = c.execute(
                "SELECT kind, service, subject, occasion FROM memories_notify_log "
                f"WHERE (kind, service, subject, occasion) IN (VALUES {values}) "
                "AND outcome != ?",
                [*(part for key in chunk for part in key), NOTIFY_OWED_LEGACY],
            ).fetchall()
            out.update((k, s, sub, occ) for k, s, sub, occ in rows)
    return out


def prune_memory_notifications(before: datetime) -> int:
    """Delete ledger rows whose last outcome write is older than ``before``.

    Returns the number of rows deleted.
    """
    with closing(_connect()) as c, c:
        cur = c.execute(
            "DELETE FROM memories_notify_log WHERE at < ?", (_utc_iso(before),)
        )
        return cur.rowcount


# ``recap_opened`` markers: one internal pref per (service, year), written the
# first time the member-recap route served a recap of that year to the page.
# The value is the UTC ISO time of that first write. Never pruned: one small
# row per service and year. ``service`` is always the canonical service id
# (``get_service_enum(...).value``); the callers canonicalise it (the recap
# route through ``backend.api.memories._canonical``, the notifier through the
# service ids it is started with). These helpers do not: another spelling is
# another marker.
RECAP_OPENED_PREF_PREFIX = f"{INTERNAL_PREF_PREFIX}recap_opened:"


def recap_opened_key(service: str, year: int) -> str:
    """The internal prefs key of the ``recap_opened`` marker of (service, year);
    ``service`` is the canonical service id (not canonicalised here)."""
    return f"{RECAP_OPENED_PREF_PREFIX}{service}:{int(year)}"


def mark_recap_opened(service: str, year: int, *, at: datetime | None = None) -> bool:
    """Write the ``recap_opened`` marker of (service, year) unless it exists.

    ``service`` must be the canonical service id; the caller canonicalises
    it (see the comment above).

    Returns True when this call wrote it (the first time), False when it was
    already there (left as it was). One statement, so two concurrent marks
    never both return True. ``at`` defaults to now (UTC ISO string).
    """
    with closing(_connect()) as c, c:
        cur = c.execute(
            "INSERT INTO prefs(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING",
            (recap_opened_key(service, year), json.dumps(_utc_iso(at))),
        )
        return cur.rowcount == 1


def recap_opened(service: str, year: int) -> bool:
    """Whether the ``recap_opened`` marker of (service, year) exists;
    ``service`` is the canonical service id (not canonicalised here)."""
    with closing(_connect()) as c, c:
        row = c.execute(
            "SELECT 1 FROM prefs WHERE key=?", (recap_opened_key(service, year),)
        ).fetchone()
    return row is not None


def get_card_baseline(
    service: str, member_id: str
) -> tuple[frozenset[str], str] | None:
    """``(earned keys, data hash)`` of a person's last card check, or None."""
    with closing(_connect()) as c, c:
        row = c.execute(
            "SELECT keys, data_hash FROM memories_card_baseline "
            "WHERE service=? AND member_id=?",
            (service, member_id),
        ).fetchone()
    if row is None:
        return None
    return frozenset(json.loads(row[0])), row[1]


def put_card_baseline(
    service: str, member_id: str, keys: Iterable[str], data_hash: str
) -> None:
    """Replace a person's card baseline; keys are stored as a sorted JSON array."""
    with closing(_connect()) as c, c:
        c.execute(
            "INSERT INTO memories_card_baseline(service,member_id,keys,data_hash,at) "
            "VALUES(?,?,?,?,?) ON CONFLICT(service,member_id) DO UPDATE SET "
            "keys=excluded.keys, data_hash=excluded.data_hash, at=excluded.at",
            (
                service,
                member_id,
                json.dumps(sorted(set(keys)), ensure_ascii=False),
                data_hash,
                _utc_iso(None),
            ),
        )


def clear_card_baselines() -> int:
    """Delete every card baseline; returns how many were deleted."""
    with closing(_connect()) as c, c:
        return c.execute("DELETE FROM memories_card_baseline").rowcount


def get_prefs() -> dict[str, Any]:
    with closing(_connect()) as c, c:
        rows = c.execute("SELECT key, value FROM prefs").fetchall()
    return {k: json.loads(v) for k, v in rows}


def set_prefs(patch: dict[str, Any]) -> None:
    with closing(_connect()) as c, c:
        for k, v in patch.items():
            c.execute(
                "INSERT INTO prefs(key,value) VALUES(?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (k, json.dumps(v)),
            )


def get_conversation(path: str) -> dict[str, Any]:
    with closing(_connect()) as c, c:
        row = c.execute(
            "SELECT data FROM conversation_state WHERE path=?", (path,)
        ).fetchone()
    return json.loads(row[0]) if row else {}


def set_conversation(path: str, patch: dict[str, Any]) -> None:
    # SD-BE-SVC-10: do the read-modify-write inside ONE connection/transaction.
    # Previously the read (get_conversation) and the write used two separate
    # connections, so concurrent PATCHes to the same path could drop keys the
    # moment these ran off the single event-loop thread. `dict.update` semantics
    # are preserved (a null/None value SETS the key, it is not a delete).
    with closing(_connect()) as c, c:
        row = c.execute(
            "SELECT data FROM conversation_state WHERE path=?", (path,)
        ).fetchone()
        merged = json.loads(row[0]) if row else {}
        merged.update(patch)
        c.execute(
            "INSERT INTO conversation_state(path,data) VALUES(?,?) "
            "ON CONFLICT(path) DO UPDATE SET data=excluded.data",
            (path, json.dumps(merged)),
        )


def get_all_conversations() -> dict[str, dict]:
    """Every conversation_state row as {path: data-dict}. Small; loaded once at startup."""
    with closing(_connect()) as c, c:
        rows = c.execute("SELECT path, data FROM conversation_state").fetchall()
    return {path: json.loads(data) for path, data in rows}


def get_translations(keys: list[str]) -> dict[str, str]:
    if not keys:
        return {}
    q = ",".join("?" * len(keys))
    now = time.time()
    with closing(_connect()) as c, c:
        rows = c.execute(
            f"SELECT k, v FROM translation_cache WHERE k IN ({q})", keys
        ).fetchall()
        if rows:
            row_q = ",".join("?" * len(rows))
            c.execute(
                f"UPDATE translation_cache SET last_used=? WHERE k IN ({row_q})",
                [now, *[k for k, _ in rows]],
            )
    return {k: v for k, v in rows}


def put_translations(items: dict[str, str]) -> None:
    now = time.time()
    with closing(_connect()) as c, c:
        for k, v in items.items():
            c.execute(
                "INSERT INTO translation_cache(k,v,last_used) VALUES(?,?,?) "
                "ON CONFLICT(k) DO UPDATE SET v=excluded.v, last_used=excluded.last_used",
                (k, v, now),
            )
        (count,) = c.execute("SELECT COUNT(*) FROM translation_cache").fetchone()
        if count > _MAX_TRANSLATIONS:
            c.execute(
                "DELETE FROM translation_cache WHERE k IN ("
                "SELECT k FROM translation_cache ORDER BY last_used ASC LIMIT ?)",
                (count - _MAX_TRANSLATIONS,),
            )


def clear_translations() -> None:
    with closing(_connect()) as c, c:
        c.execute("DELETE FROM translation_cache")


def is_migrated() -> bool:
    return bool(get_prefs().get("_migrated"))


def migrate_dump(dump: dict) -> None:
    if is_migrated():
        return
    prefs = dump.get("prefs", {})
    public = {k: v for k, v in prefs.items() if not is_internal_pref(k)}
    if len(public) != len(prefs):
        logger.warning(
            "app_state_internal_prefs_dropped",
            source="migrate",
            count=len(prefs) - len(public),
        )
    set_prefs(public)
    for path, data in dump.get("conversations", {}).items():
        set_conversation(path, data)
    if dump.get("translations"):
        put_translations(dump["translations"])
    set_prefs({"_migrated": True})


# ---------------------------------------------------------------------------
# SD-BE-SVC-10: async off-loop wrappers.
#
# Every function above opens a fresh connection and does blocking SQLite I/O
# (worst case a `busy_timeout=5000` stall). The FastAPI handlers run on the
# event loop, so they must call these `a*` wrappers — each runs the sync body
# in a worker thread via `asyncio.to_thread`, keeping the UI backend responsive.
# The sync functions remain the source of truth (and stay usable from non-async
# callers such as startup migration); these are thin thread hops.
# ---------------------------------------------------------------------------


async def aget_prefs() -> dict[str, Any]:
    return await asyncio.to_thread(get_prefs)


async def aset_prefs(patch: dict[str, Any]) -> None:
    await asyncio.to_thread(set_prefs, patch)


async def aget_conversation(path: str) -> dict[str, Any]:
    return await asyncio.to_thread(get_conversation, path)


async def aset_conversation(path: str, patch: dict[str, Any]) -> None:
    await asyncio.to_thread(set_conversation, path, patch)


async def aget_all_conversations() -> dict[str, dict]:
    return await asyncio.to_thread(get_all_conversations)


async def aget_translations(keys: list[str]) -> dict[str, str]:
    return await asyncio.to_thread(get_translations, keys)


async def aput_translations(items: dict[str, str]) -> None:
    await asyncio.to_thread(put_translations, items)


async def aclear_translations() -> None:
    await asyncio.to_thread(clear_translations)


async def ais_migrated() -> bool:
    return await asyncio.to_thread(is_migrated)


async def amigrate_dump(dump: dict) -> None:
    await asyncio.to_thread(migrate_dump, dump)


async def aclaim_memory_notification(
    kind: str,
    service: str,
    subject: str,
    occasion: str,
    outcome: str = "pending",
    *,
    at: datetime | None = None,
) -> bool:
    return await asyncio.to_thread(
        claim_memory_notification, kind, service, subject, occasion, outcome, at=at
    )


async def afinish_memory_notification(
    kind: str,
    service: str,
    subject: str,
    occasion: str,
    outcome: str,
    *,
    at: datetime | None = None,
) -> None:
    await asyncio.to_thread(
        finish_memory_notification, kind, service, subject, occasion, outcome, at=at
    )


async def amemory_notifications_done(keys: list[NotifyKey]) -> set[NotifyKey]:
    return await asyncio.to_thread(memory_notifications_done, keys)


async def aprune_memory_notifications(before: datetime) -> int:
    return await asyncio.to_thread(prune_memory_notifications, before)


async def amark_recap_opened(
    service: str, year: int, *, at: datetime | None = None
) -> bool:
    return await asyncio.to_thread(mark_recap_opened, service, year, at=at)


async def arecap_opened(service: str, year: int) -> bool:
    return await asyncio.to_thread(recap_opened, service, year)


async def aget_card_baseline(
    service: str, member_id: str
) -> tuple[frozenset[str], str] | None:
    return await asyncio.to_thread(get_card_baseline, service, member_id)


async def aput_card_baseline(
    service: str, member_id: str, keys: Iterable[str], data_hash: str
) -> None:
    # Materialise first: a generator must not be consumed on another thread.
    await asyncio.to_thread(
        put_card_baseline, service, member_id, list(keys), data_hash
    )


async def aclear_card_baselines() -> int:
    return await asyncio.to_thread(clear_card_baselines)
