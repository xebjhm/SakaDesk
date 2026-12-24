"""Per-room memory index: derived once, cached in SQLite (spec 3.2 / 3.3).

Every Memories screen reads the cache instead of re-scanning ``messages.json``.
Two tables live in ``memories_index.db`` (app data dir):

- ``member_index``: one JSON :class:`MemberIndex` per room folder (lifetime
  aggregates, avatar history, last message).
- ``message_facts``: one compact row per message (JST date/hour, flags,
  scores, burst / caption links, media file, duration). Query it through
  :mod:`backend.services.memories.facts`.

Both are written in one transaction and keyed by ``(service_dir,
member_dir)``. The cache key is ``data_hash``: ``INDEX_VERSION`` (which folds
in a lexicon hash), size + mtime of ``messages.json`` and of the
``profile_images`` index, plus the side inputs (birthday, subscription start,
graduation, group-chat flag), so a change in any of them rebuilds the entry.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
import re
import sqlite3
import threading
import time
from bisect import bisect_left, bisect_right
from collections import Counter
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, fields
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Optional

import structlog

from backend.services.chat_kind import GROUP_CHAT_IDS, is_group_chat
from backend.services.memories import held_log, lexicon, request_timing
from backend.services.memories import selection as sel
from backend.services.memories.member_profiles import load_birthdays
from backend.services.memories.names import normalize_member_name
from backend.services.memories.subscriptions import load_subscription_starts
from backend.services import profile_images_service, shutdown_state
from backend.services.memories.locks import keyed_lock
from backend.services.platform import get_app_data_dir
from backend.services.service_utils import (
    get_service_display_name,
    get_service_identifier,
)

logger = structlog.get_logger(__name__)


def _lexicon_fingerprint() -> str:
    """Short hash of every public constant in ``lexicon``.

    Any pattern or word-list edit changes it, so cached rows derived with the
    old lexicon are rebuilt without anyone remembering to bump the version.
    """
    parts: list[str] = []
    for name in sorted(vars(lexicon)):
        if not name.isupper():
            continue
        value = getattr(lexicon, name)
        if isinstance(value, re.Pattern):
            value = (value.pattern, value.flags)
        elif isinstance(value, dict):
            value = sorted(
                (k, (v.pattern, v.flags) if isinstance(v, re.Pattern) else v)
                for k, v in value.items()
            )
        parts.append(f"{name}={value!r}")
    return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()[:12]


# Bump the leading number when the derivation rules change; the lexicon hash
# is folded in automatically. Either change rebuilds every cached row.
INDEX_VERSION = f"10-{_lexicon_fingerprint()}"
_LEADING_INT = re.compile(r"^\s*(\d+)")
_SYNC_METADATA = "sync_metadata.json"

_db_path: Optional[Path] = None


def set_db_path(path: Path) -> None:
    global _db_path
    _db_path = path


class IndexFolderUnavailable(OSError):
    """The index database's folder (the app data folder at the default path)
    could not be made. An ``OSError``, so every caller that takes one takes
    it; :func:`_get_sync` tells it from a room file that cannot be reached."""


def _path() -> Path:
    """The database path; at the default path the data folder is created
    (:class:`IndexFolderUnavailable` when that fails)."""
    if _db_path is not None:
        return _db_path
    try:
        return get_app_data_dir() / "memories_index.db"
    except OSError as e:
        raise IndexFolderUnavailable(e.errno, e.strerror) from e


# ``platform.get_app_data_dir``'s override of the data folder.
_DATA_DIR_ENV = "SAKADESK_DATA_DIR"

# The default database path, by the value of the data-folder override, as
# :func:`_path` gave it to the last schema pass there.
_default_paths: dict[str | None, Path] = {}


def _known_path() -> Path | None:
    """The database path without a call to the file system.

    The path of :func:`set_db_path`, else the default path a schema pass
    resolved under the current value of the data-folder override; ``None``
    before that pass. Only that override is read here: the default path's
    other inputs (``LOCALAPPDATA`` on Windows, the home folder) are read by
    :func:`_path` at a schema pass only, so a change of them alone is not
    seen until the next pass.
    """
    return _db_path or _default_paths.get(os.environ.get(_DATA_DIR_ENV))


# Column order of ``message_facts`` after the (service_dir, member_dir) key.
FACT_COLUMNS = (
    "id",
    "ts_utc",
    "jst_date",
    "hour",
    "minute",
    "type",
    "is_promo",
    "has_nickname",
    "greeting_mask",
    "chars",
    "importance",
    "photo_score",
    "burst_id",
    "caption_id",
    "favorited",
    "media_file",
    "duration_s",
    "is_welcome",
    "is_qa",
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS member_index (
    service_dir TEXT, member_dir TEXT, data_hash TEXT, payload TEXT,
    PRIMARY KEY(service_dir, member_dir));
CREATE TABLE IF NOT EXISTS message_facts (
    service_dir TEXT NOT NULL, member_dir TEXT NOT NULL, id INTEGER NOT NULL,
    ts_utc TEXT NOT NULL, jst_date TEXT NOT NULL,
    hour INTEGER NOT NULL, minute INTEGER NOT NULL, type TEXT NOT NULL,
    is_promo INTEGER NOT NULL, has_nickname INTEGER NOT NULL,
    greeting_mask INTEGER NOT NULL, chars INTEGER NOT NULL,
    importance INTEGER, photo_score INTEGER, burst_id INTEGER, caption_id INTEGER,
    favorited INTEGER NOT NULL, media_file TEXT, duration_s REAL,
    is_welcome INTEGER NOT NULL DEFAULT 0,
    is_qa INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(service_dir, member_dir, id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS message_facts_by_clock
    ON message_facts(service_dir, member_dir, hour, minute);
"""

# Fact queries are scoped by the primary-key prefix (service_dir, member_dir).
# The one secondary index, ``message_facts_by_clock``, serves the 同じ時刻
# time-of-day query (``facts.facts_at_clock``, refreshed every minute), which
# would otherwise scan every row of every room. The rows are unchanged, so it
# needs no INDEX_VERSION bump: SQLite fills it from the existing rows once.
# The older date / type indexes only cost space; older DBs still have them.
_DROPPED_INDEXES = ("message_facts_by_date", "message_facts_by_type")

# Columns added after the first release of ``message_facts``: ``(name, DDL)``.
# A DB created before them gets them through ``ALTER TABLE`` on open; the
# INDEX_VERSION bump that shipped with each one rebuilds every row, so the
# DEFAULT only covers the moment before that rebuild.
_ADDED_COLUMNS = (
    ("is_welcome", "INTEGER NOT NULL DEFAULT 0"),
    ("is_qa", "INTEGER NOT NULL DEFAULT 0"),
)


# One bulk row read of this DB at a time, process-wide. CPython's sqlite3
# releases the GIL around every row step, so N worker threads reading rows at
# once hand the GIL back and forth on each row and wait out the switch
# interval every time (the "convoy" effect): six concurrent reads of ~3000
# rows took ~25 s instead of ~0.2 s. Serialised, each read keeps the GIL hot.
_ROW_READS = threading.Lock()


@contextlib.contextmanager
def row_reads() -> Iterator[None]:
    """Hold the process-wide row-read lock (see ``_ROW_READS``). Blocking.

    The wait for it is reported to ``request_timing`` (``row_lock_ms``).
    """
    waiting = time.perf_counter()
    with _ROW_READS:
        request_timing.lock_waited(request_timing.LOCK_ROW, waiting)
        yield


# Seconds a statement waits for a locked database (``busy_timeout=5000``).
_BUSY_TIMEOUT_S = 5.0

# Database files whose schema pass ran in this process: path -> the file's
# ``(device, inode)`` when it ended. A connection to such a file is opened
# bare (see :func:`_connect`).
_schema_ready: dict[str, tuple[int, int]] = {}


# Database files whose remembered schema pass was forgotten because a
# statement on a bare connection found a table missing (see :func:`_connect`).
_schema_lost: set[str] = set()


def _forget_schema(path: str, e: sqlite3.Error) -> None:
    """Forget the schema pass of ``path`` when ``e`` says a table is missing:
    the file at the path has the identity of the one the pass ran on but not
    its schema (a database written in place). Logs
    ``memory_index_schema_lost`` (info) once per loss."""
    if "no such table" not in str(e) or path not in _schema_ready:
        return
    _schema_ready.pop(path, None)
    _schema_lost.add(path)
    logger.info("memory_index_schema_lost", error_type=type(e).__name__)


class _BareConnection(sqlite3.Connection):
    """A bare connection (no schema pass) that forgets the file's schema
    pass when one of its statements finds a table missing; the error is
    raised as before."""

    index_path: str = ""

    def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
        try:
            return super().execute(sql, parameters)
        except sqlite3.OperationalError as e:
            _forget_schema(self.index_path, e)
            raise

    def executemany(self, sql: str, parameters: Any, /) -> sqlite3.Cursor:
        try:
            return super().executemany(sql, parameters)
        except sqlite3.OperationalError as e:
            _forget_schema(self.index_path, e)
            raise

    def executescript(self, sql_script: str, /) -> sqlite3.Cursor:
        try:
            return super().executescript(sql_script)
        except sqlite3.OperationalError as e:
            _forget_schema(self.index_path, e)
            raise


def _file_identity(path: Path) -> tuple[int, int] | None:
    """``(device, inode)`` of the non-empty file at ``path``, else ``None``."""
    try:
        st = path.stat()
    except OSError:
        return None
    return (st.st_dev, st.st_ino) if st.st_size else None


def _connect() -> sqlite3.Connection:
    """A connection to the index database, its schema in place.

    The schema pass (WAL mode, the tables, the dropped indexes, the added
    columns) runs on the first connection of this process to a database
    file, and again when the file at the path is missing, empty or another
    file (deleted, replaced by an older one). Every other connection is
    opened bare: WAL mode is kept in the file and the busy timeout is the
    connection's own. Each statement of the pass releases the interpreter
    lock, and a worker thread that gives the lock up while another thread
    computes waits a switch interval or more to get it back; one cache hit
    opens several connections.

    A bare connection is two calls that release the lock: the ``stat`` that
    identifies the file, on every connection, and the open. Its path comes
    from :func:`_known_path`; :func:`_path`, which creates the data folder
    at the default path, runs with the schema pass only. A bare open that
    fails (``memory_index_bare_open_failed``, ``error_type``) is tried again
    as a schema pass, which creates a missing data folder.

    Each schema pass that ends logs one ``memory_index_schema_pass``
    (info, ``reason``): ``first`` (no pass is remembered for the path
    :func:`_known_path` gives, or it gives none yet), ``file_changed`` (a
    pass is remembered and the file at the path is missing, empty or another
    file), ``schema_missing`` (the pass was forgotten, below) or
    ``bare_open_failed``. It is one line per pass, and a bare
    connection logs nothing. Passes can coincide: threads that connect at
    the same moment, before a pass for the file is remembered (a first open,
    or the first opens after the file changed), each run a pass and each
    log a line, up to one per worker thread.

    Limits. Another file is recognised by its device and inode numbers only:
    a database written at a path this process has connected to (deleted,
    then created again there) can get the numbers of the file it replaces
    and is then opened bare, without its schema pass. A database that
    replaces the index must be moved into place (``os.replace``). Such a
    file heals in the process: the first statement on a bare connection
    that fails with "no such table" forgets the file's pass
    (``memory_index_schema_lost``, info; the error is raised as before), so
    the next connection runs the schema pass again. A file deleted between
    the identity check and the bare open is opened as a new, empty database
    and heals the same way: the statement of that caller fails once (no
    such table), and the next connection runs the schema pass.

    Each connection is reported to ``request_timing`` (``connects``,
    ``connect_ms``).
    """
    started = time.perf_counter()
    conn: sqlite3.Connection | None = None
    reason = "first"
    path = _known_path()
    if path is not None:
        known = _schema_ready.get(str(path))
        if known is not None and known == _file_identity(path):
            try:
                bare = sqlite3.connect(
                    path, timeout=_BUSY_TIMEOUT_S, factory=_BareConnection
                )
                bare.index_path = str(path)
                conn = bare
            except sqlite3.Error as e:
                logger.warning(
                    "memory_index_bare_open_failed", error_type=type(e).__name__
                )
                reason = "bare_open_failed"
        elif known is not None:
            reason = "file_changed"
        elif str(path) in _schema_lost:
            reason = "schema_missing"
    if conn is None:
        default = _db_path is None
        override = os.environ.get(_DATA_DIR_ENV)
        path = _path()
        conn = _connect_with_schema(path)
        logger.info("memory_index_schema_pass", reason=reason)
        identity = _file_identity(path)
        _schema_lost.discard(str(path))
        if identity is not None:
            _schema_ready[str(path)] = identity
            if default:
                _default_paths[override] = path
    request_timing.connected(started)
    return conn


def _connect_with_schema(path: Path) -> sqlite3.Connection:
    """A connection to ``path`` after the schema pass (see :func:`_connect`)."""
    conn = sqlite3.connect(path)
    # busy_timeout first: the journal_mode switch itself can hit a locked DB.
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(_SCHEMA)  # IF NOT EXISTS: survives a deleted DB
    for name in _DROPPED_INDEXES:
        conn.execute(f"DROP INDEX IF EXISTS {name}")
    have = {row[1] for row in conn.execute("PRAGMA table_info(message_facts)")}
    for name, ddl in _ADDED_COLUMNS:
        if name not in have:
            conn.execute(f"ALTER TABLE message_facts ADD COLUMN {name} {ddl}")
            logger.info("memory_index_column_added", column=name)
    return conn


@dataclass
class MemberIndex:
    """Derived data for ONE ROOM FOLDER (``<gid> <room>/<mid> <name>``).

    It is per room, not per person: a member with two 1:1 rooms (a re-opened
    room under a new id) or with messages in a communal room has one
    MemberIndex per folder. Use :func:`list_members` for the person-level
    view, and skip ``is_group_chat`` entries for member-centric features.
    """

    member_dir: str = ""  # POSIX, relative to the service dir
    member_id: str = ""
    group_id: str = ""
    is_group_chat: bool = False  # communal / multi-sender room
    name_norm: str = ""
    hour_hist: list[int] = field(default_factory=lambda: [0] * 24)  # JST, non-promo
    first_ts: dict[str, str] = field(default_factory=dict)  # type -> UTC ISO
    last_ts: dict[str, str] = field(default_factory=dict)  # type -> UTC ISO
    # {"id", "ts" (UTC ISO), "type"} of her newest message of any type.
    last_message: dict[str, Any] | None = None
    # profile_images history, oldest first: {"kind", "file", "first_seen"}.
    # The oldest entry per kind is when archiving began, not a change.
    avatar_changes: list[dict[str, Any]] = field(default_factory=list)
    first_nickname_id: int | None = None  # includes promo texts, never the welcome
    counts_by_year: dict[int, dict[str, int]] = field(default_factory=dict)
    bursts: list[list[int]] = field(default_factory=list)
    # Per-message importance, photo score and caption link live in the
    # ``message_facts`` rows (``importance`` / ``photo_score`` / ``caption_id``).
    promo_ids: set[int] = field(default_factory=set)
    # All words, promo included (unlike greeting_counts); never the welcome.
    nickname_count: int = 0
    # Multi-label (a message counts for every class it contains); non-promo words.
    greeting_counts: dict[str, int] = field(default_factory=dict)
    birthday: str | None = None
    subscription_start: str | None = None  # stored input (subscriptions.json)
    # JST date (``YYYY-MM-DD``) of the room's earliest flagged welcome: the day
    # the fan really joined. Wins over ``subscription_start`` for the room's
    # special dates and for ``MemberSummary.subscription_start``.
    welcome_date: str | None = None
    # 1:1 rooms only: the room's group is closed and no open 1:1 room holds the
    # same name. Always False for group chats (prefer a missed graduation).
    graduated: bool = False
    data_hash: str = ""
    # Runtime only (not stored): the cache write failed, so the fact rows are
    # missing or stale until the next successful build.
    cache_stale: bool = field(default=False, compare=False)
    # Runtime only (not stored): no index could be built because a file it
    # needs could not be reached (an ``OSError``: the room's ``messages.json``
    # gone or unreadable, or the index database's folder); ``data_hash`` is
    # then empty. False for an index that was read or built, and for a room
    # whose ``messages.json`` was read but could not be built.
    out_of_reach: bool = field(default=False, compare=False)
    # Runtime only (not stored): out of reach because the index database's
    # folder could not be made (:class:`IndexFolderUnavailable`), not the room.
    index_folder_unavailable: bool = field(default=False, compare=False)
    # Runtime only (not stored): out of reach, and so on at least
    # ``HOLD_OUT_READS`` reads in a row spanning at least ``HOLD_OUT_SPAN_S``
    # (:func:`_get_sync`): the room is held out of its group's lists.
    held_out: bool = field(default=False, compare=False)

    def to_json(self) -> str:
        d = {f.name: getattr(self, f.name) for f in fields(self)}
        d.pop("cache_stale")
        d.pop("out_of_reach")
        d.pop("index_folder_unavailable")
        d.pop("held_out")
        d["promo_ids"] = sorted(self.promo_ids)
        return json.dumps(d, ensure_ascii=False)

    @classmethod
    def from_json(cls, payload: str) -> MemberIndex:
        d = json.loads(payload)
        d["counts_by_year"] = {int(y): v for y, v in d["counts_by_year"].items()}
        for key in ("captions", "importance", "photo_scores"):
            d.pop(key, None)  # written by index versions before 4
        d.pop("longest_streak_days", None)  # written before the streak cards went
        d["promo_ids"] = set(d["promo_ids"])
        d.pop("cache_stale", None)
        d.pop("out_of_reach", None)
        d.pop("index_folder_unavailable", None)
        d.pop("held_out", None)
        return cls(**d)


@dataclass(frozen=True)
class _Inputs:
    """Side inputs shared by all members of one service."""

    birthdays: dict[str, str]
    sub_starts: dict[str, str]
    closed_groups: frozenset[str]
    service_id: str = ""
    room_sizes: dict[str, int] = field(default_factory=dict)  # gid -> members
    open_solo_names: frozenset[str] = frozenset()  # name_norm in open 1:1 rooms
    rooms: _Rooms = ()
    scan: str = "ok"  # the status of :func:`_scan_rooms`

    @property
    def scan_ok(self) -> bool:
        return self.scan == _SCAN_OK


_Rooms = tuple[tuple[Path, tuple[Path, ...]], ...]

# Single-member reads reuse a recent room scan: listing every room folder
# costs a stat per folder (hundreds of ms on a slow or network drive) and
# rooms appear rarely. ``build_all`` always scans fresh (it prunes on it).
_ROOMS_TTL_SECONDS = 30.0
_rooms_cache: dict[str, tuple[float, _Rooms]] = {}


_SCAN_OK = "ok"
# ``messages/`` is not there and the nearest folder above it that exists can
# be listed: the part below it (``messages/``, the service folder or the
# output root itself) left the disk
_SCAN_GONE = "gone"
# ``messages/`` is not there and the storage cannot be reached: no folder
# above it exists at all (an unplugged drive, a share that is not there) or
# one on the way up raised an ``OSError`` other than "not found"
_SCAN_AWAY = "away"
_SCAN_FAILED = "failed"  # listing ``messages/`` or a folder in it raised


def _listable(path: Path) -> bool | None:
    """Whether ``path`` can be listed: True, False when it is not there
    (``FileNotFoundError``), None for any other ``OSError``. One open of the
    folder; no entry is read."""
    try:
        with os.scandir(path):
            return True
    except FileNotFoundError:
        return False
    except OSError:
        return None


def _missing_messages_scan(service_data_dir: Path) -> str:
    """The scan status of a service whose ``messages/`` is not there.

    Walks up from the service folder to the nearest folder that exists:
    gone when it can be listed (whatever is missing below it: ``messages/``,
    the service folder or the output root); away when one on the way raises
    an ``OSError`` other than "not found", or when no folder above exists at
    all (the anchor itself is not there: on Windows an unplugged drive's
    ``D:\\`` or a share that cannot be found). One open of each folder up to
    the nearest one that exists, no entry read; runs only on this abnormal
    path.
    """
    path = service_data_dir
    while True:
        listable = _listable(path)
        if listable is True:
            return _SCAN_GONE
        if listable is None:
            return _SCAN_AWAY
        if path.parent == path:  # no ancestor exists
            return _SCAN_AWAY
        path = path.parent


def _stored_rooms(service_dir: str) -> set[str] | None:
    """The ``member_dir`` of every stored row of the service (any hash);
    None on a database error or an index folder that cannot be made
    (``memory_index_stored_rooms_failed``)."""
    try:
        with contextlib.closing(_connect()) as c:
            rows = c.execute(
                "SELECT member_dir FROM member_index WHERE service_dir=?",
                (service_dir,),
            ).fetchall()
    except (sqlite3.Error, OSError) as e:
        logger.warning("memory_index_stored_rooms_failed", error_type=type(e).__name__)
        return None
    return {r[0] for r in rows}


def _scan_rooms(service_data_dir: Path, *, fresh: bool = True) -> tuple[_Rooms, str]:
    """``((group_dir, member_dirs), ...)`` with ``messages.json``, and the
    scan's status: ``ok``; ``gone`` or ``away`` when ``messages/`` itself is
    not there (:func:`_missing_messages_scan`: gone while the nearest folder
    above it that exists can be listed, away while the storage cannot be
    reached); ``failed`` for any other ``OSError`` (also a
    ``FileNotFoundError`` below ``messages/``, such as a group folder gone
    during the scan; the rooms read so far are returned).

    A room folder without a ``messages.json`` (or whose file cannot be
    stat'ed) is listed when the index holds a stored row for it: a room that
    cannot be read just now, not "not a room" (one read of the stored rows,
    only when the scan found such a folder; a database error there makes the
    scan ``failed``, ``memory_index_bare_rooms_unknown``). Without a stored
    row it is left out (a folder a sync has not filled yet).

    When it is not ``ok`` the caller must not treat absent rooms as deleted.
    With ``fresh=False`` a successful scan younger than ``_ROOMS_TTL_SECONDS``
    is reused.
    """
    key = str(service_data_dir)
    if not fresh:
        hit = _rooms_cache.get(key)
        if hit is not None and hit[0] > time.monotonic():
            return hit[1], _SCAN_OK
    root = service_data_dir / "messages"
    out: list[tuple[Path, tuple[Path, ...]]] = []
    try:
        with os.scandir(root) as groups:
            group_entries = sorted(
                (g for g in groups if g.is_dir()), key=lambda g: g.name
            )
    except FileNotFoundError:
        # Not "ok": never prune the cache because the folder is missing (e.g.
        # an unplugged output drive). Only the root's absence is gone / away.
        # debug: the listing's verdict line after it carries the reason at
        # its own level
        logger.debug("memory_index_no_messages_dir")
        return (), _missing_messages_scan(service_data_dir)
    except OSError as e:
        logger.warning("memory_index_scan_failed", error_type=type(e).__name__)
        return (), _SCAN_FAILED
    bare: list[Path] = []  # room folders without a ``messages.json``
    try:
        for g in group_entries:
            with os.scandir(g.path) as entries:
                names = sorted(e.name for e in entries if e.is_dir())
            group = root / g.name
            members: list[Path] = []
            for n in names:
                members.append(group / n)
                if not (group / n / "messages.json").is_file():
                    bare.append(group / n)
            out.append((group, tuple(members)))
    except OSError as e:
        # also a group folder gone during the scan: a failed scan, not "missing"
        logger.warning("memory_index_scan_failed", error_type=type(e).__name__)
        rooms, _ = _without_bare(service_data_dir, out, bare, None)
        return rooms, _SCAN_FAILED
    stored = _stored_rooms(key) if bare else set()
    rooms, kept = _without_bare(service_data_dir, out, bare, stored)
    if stored is None:
        logger.warning("memory_index_bare_rooms_unknown", rooms=len(bare))
        return rooms, _SCAN_FAILED
    if kept:
        # debug: it lasts as long as the file is away, on every listing; each
        # read of such a room logs ``memory_index_failed`` itself
        logger.debug("memory_index_bare_rooms", rooms=kept)
    _rooms_cache[key] = (time.monotonic() + _ROOMS_TTL_SECONDS, rooms)
    return rooms, _SCAN_OK


def _without_bare(
    service_data_dir: Path,
    out: Sequence[tuple[Path, tuple[Path, ...]]],
    bare: Sequence[Path],
    stored: set[str] | None,
) -> tuple[_Rooms, int]:
    """``out`` without the folders of ``bare`` that have no stored row in
    ``stored`` (all of them when it is None), groups left empty dropped,
    and how many bare folders were kept."""
    drop = {
        d for d in bare if stored is None or _rel(service_data_dir, d) not in stored
    }
    rooms = tuple(
        (group, kept)
        for group, members in out
        if (kept := tuple(m for m in members if m not in drop))
    )
    return rooms, len(bare) - len(drop)


def _load_inputs(service_data_dir: Path, *, fresh_scan: bool = True) -> _Inputs:
    closed: set[str] = set()
    try:
        meta = json.loads(
            (service_data_dir / _SYNC_METADATA).read_text(encoding="utf-8")
        )
        for gid, entry in (meta.get("server_groups") or {}).items():
            if isinstance(entry, dict) and entry.get("state") == "closed":
                closed.add(str(gid))
    except FileNotFoundError:
        pass
    except (OSError, ValueError, AttributeError, TypeError) as e:
        logger.warning(
            "memory_index_sync_metadata_unreadable", error_type=type(e).__name__
        )
    service_id = get_service_identifier(service_data_dir.name) or ""
    rooms, scan = _scan_rooms(service_data_dir, fresh=fresh_scan)
    sizes: dict[str, int] = {}
    for group, members in rooms:
        sizes[_leading_id(group.name)] = sum(
            not _is_official(service_id, m) for m in members
        )
    open_solo: set[str] = set()
    for group, members in rooms:
        gid = _leading_id(group.name)
        if gid in closed:
            continue
        open_solo.update(
            _name_norm(m) for m in members if not _group_chat(service_id, m, sizes)
        )
    return _Inputs(
        birthdays=load_birthdays(service_data_dir),
        sub_starts=load_subscription_starts(service_data_dir),
        closed_groups=frozenset(closed),
        service_id=service_id,
        room_sizes=sizes,
        open_solo_names=frozenset(open_solo),
        rooms=rooms,
        scan=scan,
    )


def _is_official(service_id: str, member_dir: Path) -> bool:
    """An official-account folder (e.g. ``33 櫻坂46``) inside a member's room.

    pysaka's extra-author recovery writes it next to the member's own folder.
    It is not a member, so it must not count toward the room's size.
    """
    if _leading_id(member_dir.name) in GROUP_CHAT_IDS.get(service_id, set()):
        return True
    if not service_id:
        return False
    try:
        display = normalize_member_name(get_service_display_name(service_id))
    except ValueError:
        return False
    return _name_norm(member_dir) == display


def _group_chat(service_id: str, member_dir: Path, sizes: dict[str, int]) -> bool:
    """Is this folder part of a group chat (rather than a 1:1 room)?

    Official-account folders always count as group chats (never listed as
    members). In a non-communal room, a folder named like the room itself is
    its owner's 1:1 chat, whatever other senders were recovered next to it.
    """
    gid = _leading_id(member_dir.parent.name)
    if _is_official(service_id, member_dir) or gid in GROUP_CHAT_IDS.get(
        service_id, set()
    ):
        return True
    room_raw = member_dir.parent.name.partition(" ")[2]
    if _name_norm(member_dir) == normalize_member_name(room_raw):
        return False
    return is_group_chat(service_id, gid, sizes.get(gid, 1))


def _name_norm(member_dir: Path) -> str:
    _, _, raw_name = member_dir.name.partition(" ")
    return normalize_member_name(raw_name)


def _leading_id(name: str) -> str:
    m = _LEADING_INT.match(name)
    return m.group(1) if m else ""


def _rel(service_data_dir: Path, member_dir: Path) -> str:
    try:
        return member_dir.relative_to(service_data_dir).as_posix()
    except ValueError:
        return member_dir.as_posix()


def _identity(service_data_dir: Path, member_dir: Path, inputs: _Inputs) -> MemberIndex:
    """Empty index carrying everything derivable without reading messages."""
    gid = _leading_id(member_dir.parent.name)
    name_norm = _name_norm(member_dir)
    group_chat = _group_chat(inputs.service_id, member_dir, inputs.room_sizes)
    graduated = (
        not group_chat
        and gid in inputs.closed_groups
        and name_norm not in inputs.open_solo_names
    )
    return MemberIndex(
        member_dir=_rel(service_data_dir, member_dir),
        member_id=_leading_id(member_dir.name),
        group_id=gid,
        is_group_chat=group_chat,
        name_norm=name_norm,
        birthday=inputs.birthdays.get(name_norm),
        subscription_start=inputs.sub_starts.get(gid),
        graduated=graduated,
    )


def _stat_part(path: Path) -> str:
    try:
        st = path.stat()
    except OSError:
        return "-"
    return f"{st.st_size}:{st.st_mtime_ns}"


def _data_hash(messages_path: Path, base: MemberIndex) -> str:
    st = messages_path.stat()
    key = "|".join(
        [
            INDEX_VERSION,
            str(st.st_size),
            str(st.st_mtime_ns),
            _stat_part(
                messages_path.parent
                / profile_images_service.DIR_NAME
                / profile_images_service.INDEX_NAME
            ),
            base.birthday or "",
            base.subscription_start or "",
            "1" if base.graduated else "0",
            "1" if base.is_group_chat else "0",
        ]
    )
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _parse_ts(raw: Any) -> datetime | None:
    if not isinstance(raw, str):
        return None
    try:
        ts = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)


_Extras = dict[int, tuple[str | None, float | None]]  # id -> (media_file, seconds)


def _duration(raw: Any) -> float | None:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    return float(raw) if raw >= 0 else None


def _load_msgs(messages_path: Path) -> tuple[list[sel.Msg], int, _Extras]:
    data = json.loads(messages_path.read_text(encoding="utf-8"))
    out: list[sel.Msg] = []
    extras: _Extras = {}
    skipped = 0
    for m in data["messages"]:
        ts = _parse_ts(m.get("timestamp"))
        try:
            mid = int(m["id"])
        except (KeyError, TypeError, ValueError):
            ts = None
        if ts is None:
            skipped += 1
            continue
        out.append(
            sel.Msg(
                id=mid,
                ts=ts,
                type=str(m.get("type") or ""),
                text=str(m.get("content") or ""),
                favorited=bool(m.get("is_favorite")),
            )
        )
        media_file = m.get("media_file")
        duration = _duration(m.get("media_duration"))
        if isinstance(media_file, str) or duration is not None:
            extras[mid] = (
                media_file if isinstance(media_file, str) else None,
                duration,
            )
    out.sort(key=lambda m: (m.ts, m.id))
    return out, skipped, extras


def _is_holiday(d: date, birthday: date | None, sub_start: date | None) -> bool:
    """12/24, 12/25, 1/1, her birthday, or the fan's subscription anniversary.

    A fixed list on purpose: the backend has no Japanese public-holiday data
    (only the frontend calendar bundles ``@holiday-jp/holiday_jp``), and the
    photo-score bonus is about personal special days rather than public ones.
    """
    if (d.month, d.day) in ((12, 24), (12, 25), (1, 1)):
        return True
    return any(
        x is not None and (x.month, x.day) == (d.month, d.day)
        for x in (birthday, sub_start)
    )


def _parse_date(raw: str | None) -> date | None:
    try:
        return date.fromisoformat(raw) if raw else None
    except ValueError:
        return None


def _utc_iso(ts: datetime) -> str:
    return ts.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _derive(
    msgs: list[sel.Msg], idx: MemberIndex, extras: _Extras | None = None
) -> list[tuple[Any, ...]]:
    """Single pass over time-sorted messages; fills ``idx`` in place.

    Returns one ``message_facts`` row per message (``FACT_COLUMNS`` order).

    "Words" are every message with its own non-empty text: texts, and
    photo/video/voice messages that carry a caption. A media message's own
    text is its caption first (and decides whether it is promo); only media
    without text fall back to the nearest text within +-3 min.

    The subscription welcome (``selection.welcome_ids``) is flagged
    ``is_welcome``. It is never "her words": no importance, no nickname or
    greeting count, never a photo's caption. Counts (per year, per type, the hour histogram)
    still include it: it is a message she sent.
    """
    birthday = _parse_date(idx.birthday)
    welcome = sel.welcome_ids(msgs, _parse_date(idx.subscription_start))
    idx.welcome_date = next(
        (sel.jst(m.ts).date().isoformat() for m in msgs if m.id in welcome), None
    )
    # the real first day: the welcome's date, else the stored start
    start_raw = idx.welcome_date or idx.subscription_start
    sub_start = _parse_date(start_raw)
    if welcome:
        logger.info("memory_index_welcome", member_id=idx.member_id, count=len(welcome))
    words = [m for m in msgs if m.text.strip()]
    # pairing candidates (a welcome is never a photo's caption)
    texts = [m for m in words if m.type == "text" and m.id not in welcome]
    media = [m for m in msgs if m.type in sel.MEDIA_TYPES]
    text_ts = [t.ts for t in texts]

    captions: dict[int, int] = {}  # media id -> caption id (own id, or paired text)
    importance: dict[int, int] = {}  # non-promo words only
    photo_scores: dict[int, int] = {}  # non-promo photos / videos

    promo_words = {w.id for w in words if sel.is_promo(w.text)}
    idx.promo_ids = set(promo_words)

    # Bursts, captions, photo scores.
    bursts = sel.find_bursts(media)
    idx.bursts = [[m.id for m in b] for b in bursts]
    burst_of = {m.id: b for b in bursts for m in b}
    burst_id = {m.id: b[0].id for b in bursts for m in b}
    window = sel.CAPTION_WINDOW
    for p in media:
        burst = burst_of.get(p.id)
        cap: sel.Msg | None
        if p.text.strip():
            if p.id in promo_words:
                continue  # a promo caption makes a promo photo
            cap = p
        else:
            lo = (min(m.ts for m in burst) if burst else p.ts) - window
            hi = (max(m.ts for m in burst) if burst else p.ts) + window
            near = texts[bisect_left(text_ts, lo) : bisect_right(text_ts, hi)]
            if sel.photo_is_promo(p, near, burst):
                idx.promo_ids.add(p.id)
                continue
            cap = sel.caption_for(p, near, burst)
        if cap is not None:
            captions[p.id] = cap.id
        day = sel.jst(p.ts).date()
        photo_scores[p.id] = sel.photo_score(
            p,
            cap,
            last_in_burst=burst is not None and burst[-1].id == p.id,
            holiday=_is_holiday(day, birthday, sub_start),
        )

    # Words: importance, nickname, greetings.
    # Promo scope differs by field: ``nickname_count`` / ``first_nickname_id``
    # INCLUDE promo words (a nickname is a nickname wherever it appears), while
    # ``greeting_counts`` / ``importance`` / ``hour_hist`` EXCLUDE promo.
    sentences = {w.id: sel.split_sentences(w.text) for w in words}
    by_year: dict[int, list[str]] = {}
    for w in words:
        if w.id not in promo_words and w.id not in welcome:
            by_year.setdefault(sel.jst(w.ts).year, []).append(w.text)
    repeats = {y: sel.sentence_counts(ts) for y, ts in by_year.items()}
    specials: dict[int, set[date]] = {}
    greetings: Counter[str] = Counter()
    nick_ids: set[int] = set()
    masks: dict[int, int] = {}
    for w in words:
        local = sel.jst(w.ts)
        masks[w.id] = sel.greeting_mask(w.text)
        if sel.has_nickname(w.text):
            nick_ids.add(w.id)  # the raw flag, kept for the welcome too
            if w.id not in welcome:
                idx.nickname_count += 1
                if idx.first_nickname_id is None:
                    idx.first_nickname_id = w.id
        if w.id in promo_words or w.id in welcome:
            continue
        if local.year not in specials:
            specials[local.year] = sel.special_dates(
                local.year, idx.birthday, start_raw
            )
        importance[w.id] = sel.importance(
            w,
            special=local.date() in specials[local.year],
            repeated=sel.is_repeated(sentences[w.id], repeats[local.year]),
        )
        greetings.update(sel.classes_from_mask(masks[w.id]))
    idx.greeting_counts = dict(greetings)

    # Histogram, firsts / lasts, per-year counts, fact rows.
    extras = extras or {}
    rows: list[tuple[Any, ...]] = []
    for m in msgs:
        local = sel.jst(m.ts)
        iso = _utc_iso(m.ts)
        promo = m.id in idx.promo_ids
        if not promo:
            idx.hour_hist[local.hour] += 1
        idx.first_ts.setdefault(m.type, iso)
        idx.last_ts[m.type] = iso
        by_type = idx.counts_by_year.setdefault(local.year, {})
        by_type[m.type] = by_type.get(m.type, 0) + 1
        media_file, duration = extras.get(m.id, (None, None))
        rows.append(
            (
                m.id,
                iso,
                local.date().isoformat(),
                local.hour,
                local.minute,
                m.type,
                int(promo),
                int(m.id in nick_ids),
                masks.get(m.id, 0),
                len(m.text),
                importance.get(m.id),
                photo_scores.get(m.id),
                burst_id.get(m.id),
                captions.get(m.id),
                int(m.favorited),
                media_file,
                duration,
                int(m.id in welcome),
                int(m.type == "text" and sel.is_qa(m.text)),
            )
        )
    if msgs:
        last = msgs[-1]
        idx.last_message = {"id": last.id, "ts": _utc_iso(last.ts), "type": last.type}
    return rows


def _build(
    messages_path: Path, base: MemberIndex
) -> tuple[MemberIndex, list[tuple[Any, ...]]]:
    msgs, skipped, extras = _load_msgs(messages_path)
    if skipped:
        logger.warning(
            "memory_index_messages_skipped", member_id=base.member_id, count=skipped
        )
    rows = _derive(msgs, base, extras)
    base.avatar_changes = profile_images_service.history(messages_path.parent)
    return base, rows


def _cache_get(
    service_dir: str, member_dir: str, data_hash: str | None
) -> MemberIndex | None:
    """The cached index when its hash equals ``data_hash``.

    ``data_hash=None`` returns whatever row is stored (any hash): the stale
    read used while a sync is writing the service (see :func:`sync_writing`).
    A database error or a payload that cannot be read as an index (any
    error of :func:`_parse_payload`) logs ``memory_index_cache_read_failed``
    and is a miss, so the room is built again.
    """
    try:
        with contextlib.closing(_connect()) as c:
            row = c.execute(
                "SELECT data_hash, payload FROM member_index "
                "WHERE service_dir=? AND member_dir=?",
                (service_dir, member_dir),
            ).fetchone()
    except sqlite3.Error as e:
        logger.warning("memory_index_cache_read_failed", error_type=type(e).__name__)
        return None
    if row and (data_hash is None or row[0] == data_hash):
        return _parse_payload(row[1])
    return None


def _parse_payload(payload: str) -> MemberIndex | None:
    """``MemberIndex.from_json(payload)``, or None (logged
    ``memory_index_cache_read_failed``, ``error_type``) for any error: a
    stored payload of another shape (an ``AttributeError`` as well as a
    ``ValueError``) is one room's unreadable row, never a failed request."""
    try:
        return MemberIndex.from_json(payload)
    except Exception as e:  # noqa: BLE001 - one room's row; it is built again
        logger.warning("memory_index_cache_read_failed", error_type=type(e).__name__)
        return None


# Service dirs a sync is writing right now (a count per dir, so overlapping
# writers nest). A sync rewrites ``messages.json`` several times per room (new
# messages, then the deferred-media finalize), and each write changes the
# data hash. Rebuilding on every on-demand read in that window built the same
# room up to 4 times a minute; instead reads serve the stored row and the
# ``build_all`` scheduled after the sync rebuilds each changed room once.
_sync_writers: Counter[str] = Counter()


@contextlib.contextmanager
def sync_writing(service_data_dir: Path) -> Iterator[None]:
    """Mark ``service_data_dir`` as being written by a sync for the block."""
    key = str(service_data_dir)
    _sync_writers[key] += 1
    try:
        yield
    finally:
        _sync_writers[key] -= 1
        if _sync_writers[key] <= 0:
            del _sync_writers[key]


def is_sync_writing(service_data_dir: Path) -> bool:
    return _sync_writers.get(str(service_data_dir), 0) > 0


# Service dirs whose post-sync Memories refresh (member profiles, then
# ``build_all``) is scheduled or running. Birthdays and the rebuilt index land
# only when it ends, so views built before then may lack them.
_refreshers: Counter[str] = Counter()


def begin_refresh(service_data_dir: Path) -> None:
    """Mark the post-sync refresh of ``service_data_dir`` as pending."""
    _refreshers[str(service_data_dir)] += 1


def end_refresh(service_data_dir: Path) -> None:
    """Undo one :func:`begin_refresh` (extra calls are ignored)."""
    key = str(service_data_dir)
    _refreshers[key] -= 1
    if _refreshers[key] <= 0:
        del _refreshers[key]


def refresh_pending(service_data_dir: Path) -> bool:
    """True while a sync writes the service or its Memories refresh is pending."""
    return (
        is_sync_writing(service_data_dir)
        or _refreshers.get(str(service_data_dir), 0) > 0
    )


def any_refresh_pending() -> bool:
    """True while a sync writes any service or any Memories refresh is pending.

    Reads two in-memory counters only (no IO), so the thumbnail
    pre-generation worker can poll it on the event loop.
    """
    return bool(_sync_writers) or bool(_refreshers)


@dataclass(frozen=True)
class MediaRow:
    """One picture or video fact with a media file (for thumbnail pre-generation).

    ``member_dir`` and ``media_file`` are as stored (service-relative;
    ``media_file`` as written by pysaka, so it may use ``\\``); ``ts_utc``
    is the UTC ISO time.
    """

    member_dir: str
    media_file: str
    type: str
    ts_utc: str
    favorited: bool


def media_rows(service_data_dir: Path) -> list[MediaRow]:
    """Every picture / video fact with a media file of the service, starred first, then newest.

    Ordered ``favorited DESC, ts_utc DESC``. Blocking and read-only (call it
    from a worker thread); takes the row-read lock (:func:`row_reads`). A
    database error is logged (``memory_index_media_rows_failed``,
    ``error_type``) and gives ``[]``.
    """
    try:
        with row_reads(), contextlib.closing(_connect()) as c:
            rows = c.execute(
                "SELECT member_dir, media_file, type, ts_utc, favorited "
                "FROM message_facts WHERE service_dir=? "
                "AND type IN ('picture','video') AND media_file IS NOT NULL "
                "ORDER BY favorited DESC, ts_utc DESC",
                (str(service_data_dir),),
            ).fetchall()
    except sqlite3.Error as e:
        logger.warning("memory_index_media_rows_failed", error_type=type(e).__name__)
        return []
    return [MediaRow(r[0], r[1], r[2], r[3], bool(r[4])) for r in rows]


_INSERT_FACTS = (
    f"INSERT INTO message_facts(service_dir, member_dir, {', '.join(FACT_COLUMNS)}) "
    f"VALUES ({', '.join('?' * (len(FACT_COLUMNS) + 2))})"
)


def _cache_put(service_dir: str, idx: MemberIndex, rows: list[tuple[Any, ...]]) -> bool:
    """Replace the room's index row and fact rows in one transaction.

    Returns False when the write failed (logged); the caller then holds the
    only copy of the freshly derived data.
    """
    key = (service_dir, idx.member_dir)
    try:
        # closing() releases the handle; the inner ``with`` commits.
        with contextlib.closing(_connect()) as c, c:
            c.execute(
                "DELETE FROM message_facts WHERE service_dir=? AND member_dir=?", key
            )
            c.executemany(_INSERT_FACTS, (key + r for r in rows))
            c.execute(
                "INSERT OR REPLACE INTO member_index"
                "(service_dir, member_dir, data_hash, payload) VALUES (?,?,?,?)",
                (service_dir, idx.member_dir, idx.data_hash, idx.to_json()),
            )
    except sqlite3.Error as e:
        logger.warning("memory_index_cache_write_failed", error_type=type(e).__name__)
        return False
    return True


# A room that stays out of reach is held out of its group's lists after this
# many reads out of reach in a row, spanning at least this long. Three reads
# and half a minute: one request reads a room up to twice (its hash for the
# key, then its facts), so the bound is never met inside one request or a
# quick Retry, only when the room failed again on a later visit; a file a
# sync is rewriting, or a drive waking, is back well within it.
HOLD_OUT_READS = 3
HOLD_OUT_SPAN_S = 30.0

# The clock of the hold (monotonic seconds); tests replace it.
_hold_clock: Callable[[], float] = time.monotonic

# (service dir, member dir) -> (reads out of reach in a row, the first one's
# time). In process only: a restart forgets every hold.
_unreached: dict[tuple[str, str], tuple[int, float]] = {}
_UNREACHED_LOCK = threading.Lock()


def _note_unreached(key: tuple[str, str]) -> bool:
    """Count one read of the room ``key`` out of reach; whether the room is
    held out now (:data:`HOLD_OUT_READS`, :data:`HOLD_OUT_SPAN_S`)."""
    now = _hold_clock()
    with _UNREACHED_LOCK:
        count, first = _unreached.get(key, (0, now))
        count += 1
        _unreached[key] = (count, first)
    return count >= HOLD_OUT_READS and now - first >= HOLD_OUT_SPAN_S


def _note_reached(key: tuple[str, str]) -> None:
    """One read of the room ``key`` reached its file: any hold ends at once."""
    if key in _unreached:
        with _UNREACHED_LOCK:
            _unreached.pop(key, None)


def _get_sync(
    service_data_dir: Path,
    member_dir: Path,
    inputs: _Inputs,
    *,
    allow_stale: bool = False,
) -> tuple[MemberIndex, bool]:
    """Return ``(index, built)``; never raises. Blocking: call via a thread.

    With ``allow_stale`` (on-demand reads) a stored row whose hash no longer
    matches is still returned while a sync is writing the service
    (``memory_index_stale_served``); a room with no row at all is built.

    Any failure gives an empty index without a hash (not cached) and logs
    ``memory_index_failed`` (``error_type``, ``reason``): ``out_of_reach``
    for an ``OSError`` (``MemberIndex.out_of_reach`` set: a file could not
    be reached, which may heal), ``index_folder_unavailable`` for the one
    that is not the room's (:class:`IndexFolderUnavailable`: the index
    database's folder could not be made; ``out_of_reach`` and
    ``MemberIndex.index_folder_unavailable`` set, so the effect is the same),
    else ``unbuildable`` (the file was read and could not be built). A
    ``sqlite3.Error`` never gets here: the store's reads and writes take it
    themselves (``_cache_get``, ``_cache_put``).

    Each read of the room's own files out of reach is counted for the room,
    in process (an index folder that cannot be made is not); once it has
    been out of reach on :data:`HOLD_OUT_READS` reads in a row spanning
    :data:`HOLD_OUT_SPAN_S` or more, ``MemberIndex.held_out`` is set too (the
    room is held out of its group's lists, see ``facts.ROOM_HELD_OUT``). Any
    other answer for the room (a hit, a stored row served, a build, a file
    read that could not be built) ends the count and the hold at once, as
    does a current stored row found by :func:`_current_hashes`.
    """
    base = MemberIndex()
    key = ("", "")
    try:
        base = _identity(service_data_dir, member_dir, inputs)
        service_dir = str(service_data_dir)
        key = (service_dir, base.member_dir)
        messages_path = member_dir / "messages.json"
        base.data_hash = _data_hash(messages_path, base)
        cached = _cache_get(service_dir, base.member_dir, base.data_hash)
        if cached is not None:
            _note_reached(key)
            # held inside the recap preparation's member step (``held_log``)
            held_log.info(logger, "memory_index_hit", member_id=base.member_id)
            return cached, False
        if allow_stale and is_sync_writing(service_data_dir):
            stale = _cache_get(service_dir, base.member_dir, None)
            if stale is not None:
                _note_reached(key)
                logger.info(
                    "memory_index_stale_served",
                    member_id=base.member_id,
                    reason="sync_writing",
                )
                return stale, False
        start = time.perf_counter()
        idx, rows = _build(messages_path, base)
        _note_reached(key)
        idx.cache_stale = not _cache_put(service_dir, idx, rows)
        logger.info(
            "memory_index_built",
            member_id=idx.member_id,
            elapsed_ms=round((time.perf_counter() - start) * 1000),
            msgs=len(rows),
        )
        return idx, True
    except Exception as e:  # noqa: BLE001 - the index must never raise
        out_of_reach = isinstance(e, OSError)
        index_folder = isinstance(e, IndexFolderUnavailable)
        held_out = False
        if index_folder:
            reason = "index_folder_unavailable"
        elif out_of_reach:
            reason = "out_of_reach"
            held_out = bool(key[1]) and _note_unreached(key)
        else:
            reason = "unbuildable"
            if key[1]:
                _note_reached(key)
        logger.warning(
            "memory_index_failed",
            member_id=base.member_id,
            error_type=type(e).__name__,
            reason=reason,
            **({"held_out": True} if held_out else {}),
        )
        empty = MemberIndex(
            member_dir=base.member_dir,
            member_id=base.member_id,
            group_id=base.group_id,
            is_group_chat=base.is_group_chat,
            name_norm=base.name_norm,
            birthday=base.birthday,
            subscription_start=base.subscription_start,
            graduated=base.graduated,
            out_of_reach=out_of_reach,
            index_folder_unavailable=index_folder,
            held_out=held_out,
        )
        return empty, False


async def get_member_index(service_data_dir: Path, member_dir: Path) -> MemberIndex:
    """Cached index for one member; rebuilt off the event loop when stale.

    Single-flight per ``(service_dir, member_dir)``: concurrent callers wait
    for one build and then read its cache row. While a sync is writing the
    service, a stored (possibly stale) row is served instead of rebuilding
    (see :func:`sync_writing`). On any failure an empty index
    (not cached) is returned and ``memory_index_failed`` is logged; its
    ``out_of_reach`` tells a file that could not be reached from one that
    could not be built (see :func:`_get_sync`).
    """
    return (await _member_index(service_data_dir, member_dir))[0]


async def _member_index(
    service_data_dir: Path, member_dir: Path
) -> tuple[MemberIndex, bool]:
    """:func:`get_member_index` and whether it built (``_get_sync``'s flag).

    The wait for the room's lock is reported to ``request_timing``
    (``room_lock_ms``).
    """
    waiting = time.perf_counter()
    async with _room_lock(service_data_dir, member_dir):
        request_timing.lock_waited(request_timing.LOCK_ROOM, waiting)
        return await _member_index_locked(service_data_dir, member_dir)


def _room_lock(service_data_dir: Path, member_dir: Path) -> Any:
    """The single-flight lock of one room's index build."""
    return keyed_lock(("memory_index", str(service_data_dir), str(member_dir)))


async def _member_index_locked(
    service_data_dir: Path, member_dir: Path
) -> tuple[MemberIndex, bool]:
    """:func:`_member_index` for a caller that holds :func:`_room_lock`."""

    def run() -> tuple[MemberIndex, bool]:
        return _get_sync(
            service_data_dir,
            member_dir,
            _load_inputs(service_data_dir, fresh_scan=False),
            allow_stale=True,
        )

    return await asyncio.to_thread(run)


def _fresh_hashes_sync(
    service_data_dir: Path, member_dirs: Sequence[Path]
) -> list[str | None]:
    """Per room, its ``data_hash`` when the stored row is current, else ``None``. Blocking.

    One side-input load, two stats per room (``messages.json`` and the
    profile-image index: the same :func:`_data_hash` as
    :func:`_get_sync`) and one ``SELECT`` of the stored hashes; no index
    payload is read or parsed. A room whose stored hash differs (new data, or
    never built) or whose ``messages.json`` cannot be stat'ed gives ``None``.
    A database error or a failed side-input load logs
    ``memory_index_hashes_failed`` (``scope=db|inputs``) and gives ``None``
    for every room; an unexpected error for one room logs ``scope=room`` and
    gives ``None`` for it. The caller then falls back to
    :func:`get_member_index`, which never raises (nor does ``_get_sync``).
    """
    if not member_dirs:
        return []
    service_dir = str(service_data_dir)
    try:
        with contextlib.closing(_connect()) as c:
            stored: dict[str, str] = dict(
                c.execute(
                    "SELECT member_dir, data_hash FROM member_index "
                    "WHERE service_dir=?",
                    (service_dir,),
                ).fetchall()
            )
    except sqlite3.Error as e:
        logger.warning(
            "memory_index_hashes_failed", error_type=type(e).__name__, scope="db"
        )
        return [None] * len(member_dirs)
    return [
        match[1] if match is not None else None
        for match in _current_hashes(service_data_dir, member_dirs, stored)
    ]


def _current_hashes(
    service_data_dir: Path, member_dirs: Sequence[Path], stored: dict[str, str]
) -> list[tuple[str, str] | None]:
    """Per room, ``(member_dir, data_hash)`` when ``stored`` holds its current hash.

    ``stored`` maps the stored ``member_dir`` to the stored hash. ``None``
    for a room whose hash differs or is missing, and for the failures
    :func:`_fresh_hashes_sync` lists (``scope=inputs|room``). Blocking.
    """
    try:
        inputs = _load_inputs(service_data_dir, fresh_scan=False)
    except Exception as e:  # noqa: BLE001 - fall back per room, never fail the request
        logger.warning(
            "memory_index_hashes_failed", error_type=type(e).__name__, scope="inputs"
        )
        return [None] * len(member_dirs)
    out: list[tuple[str, str] | None] = []
    for d in member_dirs:
        try:
            base = _identity(service_data_dir, d, inputs)
            current = _data_hash(d / "messages.json", base)
        except OSError:
            out.append(None)
            continue
        except Exception as e:  # noqa: BLE001 - this room falls back to get_member_index
            logger.warning(
                "memory_index_hashes_failed", error_type=type(e).__name__, scope="room"
            )
            out.append(None)
            continue
        match = stored.get(base.member_dir) == current
        if match:
            _note_reached((str(service_data_dir), base.member_dir))
        out.append((base.member_dir, current) if match else None)
    return out


def current_indexes(
    c: sqlite3.Connection, service_data_dir: Path, member_dirs: Sequence[Path]
) -> list[MemberIndex | None]:
    """Per room, its stored index when it is current, else ``None``. Blocking.

    The cache hit of :func:`_get_sync` for several rooms over the caller's
    connection ``c``: one side-input load, two stats per room
    (:func:`_data_hash`: ``messages.json`` and the profile-image index), one
    ``SELECT`` of the service's stored hashes and, when a room asked is
    current, one ``SELECT`` of the payloads of the current rooms asked only.
    A room is current when its stored hash is the one its files give
    (:func:`_current_hashes`) and its stored payload, still under that hash
    at the second ``SELECT``, can be read. Nothing is built and no older row
    is served: every other room gives ``None`` (also one whose row a sync
    replaced between the two statements), and the caller reads it through
    :func:`get_member_index`. A database error logs
    ``memory_index_hashes_failed`` (``scope=db``) and gives ``None`` for
    every room; a payload that cannot be read (any error,
    :func:`_parse_payload`) logs ``memory_index_cache_read_failed`` and
    gives ``None`` for its room.
    """
    if not member_dirs:
        return []
    try:
        rows = c.execute(
            "SELECT member_dir, data_hash FROM member_index WHERE service_dir=?",
            (str(service_data_dir),),
        ).fetchall()
    except sqlite3.Error as e:
        logger.warning(
            "memory_index_hashes_failed", error_type=type(e).__name__, scope="db"
        )
        return [None] * len(member_dirs)
    stored = {row[0]: row[1] for row in rows}
    matches = _current_hashes(service_data_dir, member_dirs, stored)
    asked = [m for m in matches if m is not None]
    if not asked:
        return [None] * len(member_dirs)
    try:
        # the payloads of the current rooms asked only, each under the hash
        # it matched (a row a sync replaced since then is not served)
        marks = ",".join("?" * len(asked))
        payloads = {
            (row[0], row[1]): row[2]
            for row in c.execute(
                "SELECT member_dir, data_hash, payload FROM member_index "
                f"WHERE service_dir=? AND member_dir IN ({marks})",
                (str(service_data_dir), *(m[0] for m in asked)),
            ).fetchall()
        }
    except sqlite3.Error as e:
        logger.warning(
            "memory_index_hashes_failed", error_type=type(e).__name__, scope="db"
        )
        return [None] * len(member_dirs)
    out: list[MemberIndex | None] = []
    for match in matches:
        payload = payloads.get(match) if match is not None else None
        out.append(_parse_payload(payload) if payload is not None else None)
    return out


async def data_hashes(service_data_dir: Path, member_dirs: Sequence[Path]) -> list[str]:
    """The ``data_hash`` of each room, as ``get_member_index(...).data_hash`` gives it.

    The cheap freshness check for view-cache keys (D-M3): one worker hop
    checks every room at once (:func:`_fresh_hashes_sync`). Only the rooms
    that are not current go through :func:`get_member_index`, which builds
    them (new data after a sync) or serves the stored row while a sync is
    writing, exactly as before. Logs one ``memory_index_hashes`` (``rooms``,
    ``fresh``, ``fallback``) instead of a ``memory_index_hit`` per room.
    """
    fresh = await asyncio.to_thread(_fresh_hashes_sync, service_data_dir, member_dirs)
    out: list[str] = []
    fallback = 0
    for d, current in zip(member_dirs, fresh):
        if current is None:
            fallback += 1
            current = (await get_member_index(service_data_dir, d)).data_hash
        out.append(current)
    logger.info(
        "memory_index_hashes",
        rooms=len(out),
        fresh=len(out) - fallback,
        fallback=fallback,
    )
    return out


@dataclass(frozen=True)
class MemberSummary:
    """One person across her 1:1 rooms (communal rooms are excluded)."""

    name_norm: str
    name: str  # folder name of her newest room, as written by pysaka
    member_dirs: tuple[str, ...]  # POSIX, relative; oldest room (lowest gid) first
    member_ids: tuple[str, ...]
    group_ids: tuple[str, ...]
    # The fan's first day: the earliest welcome date across her rooms
    # (``MemberIndex.welcome_date``, read from the index cache), else the
    # earliest stored start. ``None`` when neither is known.
    subscription_start: str | None
    birthday: str | None
    graduated: bool  # every one of her rooms is graduated


def _list_members_sync(
    service_data_dir: Path, *, fresh_scan: bool = True
) -> tuple[list[MemberSummary], bool]:
    out, _, whole = _list_members_with_gaps(service_data_dir, fresh_scan=fresh_scan)
    return out, whole


# Rooms the listing tried to settle (built, failed or skipped), keyed by
# ``(db path, service dir, member dir, data hash)``: the listing never tries a
# room again for the same data in one process. Bounded, oldest out first.
_settle_tried: dict[tuple[str, str, str, str], None] = {}
_SETTLE_TRIED_MAX = 4096


def _remember_settle_tried(key: tuple[str, str, str, str]) -> None:
    _settle_tried[key] = None
    while len(_settle_tried) > _SETTLE_TRIED_MAX:
        del _settle_tried[next(iter(_settle_tried))]


def _reset_for_tests() -> None:
    """Forget the rooms the listing tried to settle, the gone services and
    the rooms out of reach."""
    _settle_tried.clear()
    _gone_listed.clear()
    _unreached.clear()


@dataclass(frozen=True)
class _Gap:
    """A room with no stored index row whose person has no welcome date."""

    member_dir: Path
    key: tuple[str, str, str, str]


def _list_members_with_gaps(
    service_data_dir: Path, *, fresh_scan: bool = True
) -> tuple[list[MemberSummary], list[_Gap], bool]:
    """The listing, the rooms worth building before it is used, and whether
    the room listing it was made from was whole. Blocking.

    Whole when :func:`_scan_rooms` was ``ok``. A ``messages/`` that is not
    there gives a whole, empty listing when it is gone (the nearest folder
    above it that exists can be listed: ``messages/``, the service folder or
    the output root left the disk) and when it is away (the storage cannot be
    reached) while the index holds no stored row for the service (nothing
    archived there: a new install before its first room, a group with
    nothing in it; a fresh or lost index while the folder is away reads the
    same, see :func:`list_members_checked`). Not whole when it is away while
    rows are stored or the rows could not be read, or when the listing
    raised another ``OSError``. ``memory_members_listed`` carries ``whole``
    and, when the scan was not ``ok``, ``reason``: ``no_archive`` (gone or
    away, no stored row), ``messages_gone`` (gone, rows stored or not
    readable), ``messages_away`` or ``scan_failed``. It is info, except
    ``no_archive`` (an unused service, the steady state) at debug, as is
    ``memory_index_no_messages_dir``, and ``messages_gone``, which can last
    for good: info on the first listing of the service in that state, then
    debug until a listing of it ends in another state (in process).

    A room is a gap when no room of her person has a cached welcome date, the
    room has **no stored index row at all** (a fresh index), no sync is
    writing the service, and the listing has not tried it for the same data
    (``_settle_tried``). It is decided from the inputs and the one column read
    this listing loads anyway; a database error on that read is no gap. A
    room the listing has tried although that read found no row for it (a
    build that failed or wrote nothing, or another listing's build that
    finished after the read) has its welcome date read again, one small read
    of those rooms only (``memory_members_rechecked``: info when it gave a
    date, else debug); a date found there counts for her start. Her other
    gaps are kept either way, so they are still built and the listing read
    again.
    """
    inputs = _load_inputs(service_data_dir, fresh_scan=fresh_scan)
    by_name: dict[str, list[tuple[MemberIndex, str, Path]]] = {}
    for _, members in inputs.rooms:
        for m in members:
            ident = _identity(service_data_dir, m, inputs)
            if ident.is_group_chat:
                continue
            raw = m.name.partition(" ")[2]
            by_name.setdefault(ident.name_norm, []).append((ident, raw, m))
    stored = _stored_welcome_dates(str(service_data_dir))
    welcomes, indexed = stored if stored is not None else ({}, None)
    whole, unlisted = _listing_whole(inputs.scan, indexed)
    writing = is_sync_writing(service_data_dir)
    persons: list[tuple[str, list[tuple[MemberIndex, str, Path]], list[_Gap]]] = []
    tried: list[str] = []
    for name_norm, rooms in by_name.items():
        rooms.sort(key=lambda r: (int(r[0].group_id or 0), r[0].member_dir))
        joined = earliest_welcome((r.member_dir for r, _, _ in rooms), welcomes)
        person_gaps: list[_Gap] = []
        if joined is None and indexed is not None and not writing:
            person_gaps, person_tried = _gaps_of(service_data_dir, rooms, indexed)
            tried.extend(person_tried)
        persons.append((name_norm, rooms, person_gaps))
    if tried:
        again = _stored_welcome_dates(str(service_data_dir), tried)
        dated = again[0] if again is not None else {}
        if dated:
            logger.info("memory_members_rechecked", rooms=len(tried), dated=len(dated))
        else:
            logger.debug("memory_members_rechecked", rooms=len(tried), dated=0)
        welcomes = {**welcomes, **dated}
    out: list[MemberSummary] = []
    gaps: list[_Gap] = []
    for name_norm, rooms, person_gaps in persons:
        # her untried rooms are built even when a tried one gave a date: one
        # of them may hold an earlier welcome day
        gaps.extend(person_gaps)
        joined = earliest_welcome((r.member_dir for r, _, _ in rooms), welcomes)
        starts = (
            [joined]
            if joined is not None
            else [r.subscription_start for r, _, _ in rooms if r.subscription_start]
        )
        out.append(
            MemberSummary(
                name_norm=name_norm,
                name=rooms[-1][1],
                member_dirs=tuple(r.member_dir for r, _, _ in rooms),
                member_ids=tuple(r.member_id for r, _, _ in rooms),
                group_ids=tuple(r.group_id for r, _, _ in rooms),
                subscription_start=min(starts) if starts else None,
                birthday=rooms[0][0].birthday,
                graduated=all(r.graduated for r, _, _ in rooms),
            )
        )
    out.sort(key=lambda s: (int(s.group_ids[0] or 0), s.name_norm))
    merged = sum(1 for s in out if len(s.member_dirs) > 1)
    # ``no_archive`` (a whole, empty listing of an unused service) is the
    # healthy steady state, listed on every notify tick: debug; so is a
    # ``messages_gone`` listed again after its first line
    gone_again = _gone_again(service_data_dir, unlisted)
    log = logger.debug if unlisted == "no_archive" or gone_again else logger.info
    log(
        "memory_members_listed",
        members=len(out),
        merged=merged,
        whole=whole,
        **({"reason": unlisted} if unlisted else {}),
    )
    return out, gaps, whole


def _listing_whole(scan: str, indexed: set[str] | None) -> tuple[bool, str | None]:
    """Whether a listing from a scan with status ``scan`` is whole, and the
    reason code when the scan was not ``ok`` (see
    :func:`_list_members_with_gaps`). ``indexed`` is the service's rooms with
    a stored row (None: unreadable)."""
    if scan == _SCAN_OK:
        return True, None
    if scan in (_SCAN_GONE, _SCAN_AWAY):
        if indexed is not None and not indexed:
            return True, "no_archive"
        if scan == _SCAN_GONE:
            return True, "messages_gone"
        return False, "messages_away"
    return False, "scan_failed"


def _archive_unlisted_sync(service_data_dir: Path) -> str | None:
    """:func:`archive_unlisted`. Blocking."""
    listable = _listable(service_data_dir / "messages")
    if listable is True:
        return None
    if listable is None:
        return "scan_failed"
    scan = _missing_messages_scan(service_data_dir)
    if scan == _SCAN_GONE:
        return None
    try:
        stored = _stored_welcome_dates(str(service_data_dir))
    except OSError:  # the index folder cannot be made: the rows are unknown
        stored = None
    whole, reason = _listing_whole(scan, stored[1] if stored is not None else None)
    return None if whole else reason


async def archive_unlisted(service_data_dir: Path) -> str | None:
    """Why a listing of the service cannot be whole just now because its
    ``messages`` folder cannot be listed at all, else None.

    The cheap form of the verdict of :func:`list_members_checked` for a
    service-wide page: one open of ``messages/`` when it is there (no room
    is listed); when it is not, the gone-or-away check of
    :func:`_scan_rooms`, and while it is away one read of the stored rows.
    ``messages_away`` (away while rooms of the service were indexed, or the
    rows could not be read) or ``scan_failed`` (``messages/`` raised another
    ``OSError``); None when it can be listed, is gone, or is away with
    nothing indexed. A group folder that fails to list is not seen here: the
    listing serves the rooms it read. Runs in a worker thread.
    """
    return await asyncio.to_thread(_archive_unlisted_sync, service_data_dir)


# Service dirs whose last listing was ``messages_gone`` (its info line written).
_gone_listed: set[str] = set()


def _gone_again(service_data_dir: Path, unlisted: str | None) -> bool:
    """Whether a listing with reason ``unlisted`` is a ``messages_gone`` of a
    service whose last listing was one too; remembers the state."""
    key = str(service_data_dir)
    if unlisted != "messages_gone":
        _gone_listed.discard(key)
        return False
    if key in _gone_listed:
        return True
    _gone_listed.add(key)
    return False


def _gaps_of(
    service_data_dir: Path,
    rooms: Sequence[tuple[MemberIndex, str, Path]],
    indexed: set[str],
) -> tuple[list[_Gap], list[str]]:
    """The rooms of one person without a welcome date that are worth a build,
    and those of her rooms without a stored row (in ``indexed``) that a
    listing has tried for the same data already (``member_dir``).

    A room whose file cannot be stat'ed is neither (the build would fail the
    same way): ``memory_members_gap_skipped`` (debug, ``reason``
    ``file_unreadable``, ``rooms``, ``error_type`` of the last such room),
    one line per person with such rooms; debug, as it lasts on every
    listing while the file cannot be read and each read of the room logs
    ``memory_index_failed`` itself."""
    out: list[_Gap] = []
    tried: list[str] = []
    unreadable: list[str] = []
    for ident, _, path in rooms:
        if ident.member_dir in indexed:
            continue
        try:
            data = _data_hash(path / "messages.json", ident)
        except OSError as e:
            unreadable.append(type(e).__name__)
            continue  # the build would fail the same way
        key = (str(_path()), str(service_data_dir), ident.member_dir, data)
        if key in _settle_tried:
            tried.append(ident.member_dir)
        else:
            out.append(_Gap(path, key))
    if unreadable:
        logger.debug(
            "memory_members_gap_skipped",
            reason="file_unreadable",
            rooms=len(unreadable),
            error_type=unreadable[-1],
        )
    return out, tried


def earliest_welcome(
    member_dirs: Iterable[str], welcomes: Mapping[str, str]
) -> str | None:
    """The start a person's welcome dates give: the earliest of her rooms'
    ``welcomes`` entries, else None. The listing's ``subscription_start``
    when it is not None, and what ``facts.get_person_facts`` checks it
    against, so the two take the same rule."""
    dates = [welcomes[d] for d in member_dirs if d in welcomes]
    return min(dates) if dates else None


def _stored_welcome_dates(
    service_dir: str, member_dirs: Sequence[str] | None = None
) -> tuple[dict[str, str], set[str]] | None:
    """``({member_dir: welcome_date}, rooms with a stored row)`` (any hash),
    of every room of the service, or of ``member_dirs`` only.

    A room not indexed yet (or indexed before index version 7) has no welcome
    entry, so its person falls back to the stored subscription start until it
    is. ``None`` on a database error (``memory_welcome_dates_failed``).
    """
    sql = (
        "SELECT member_dir, json_extract(payload, '$.welcome_date') "
        "FROM member_index WHERE service_dir=?"
    )
    args: list[str] = [service_dir]
    if member_dirs is not None:
        sql += f" AND member_dir IN ({','.join('?' * len(member_dirs))})"
        args.extend(member_dirs)
    try:
        # one small column per room: not a bulk row read, so no row_reads()
        with contextlib.closing(_connect()) as c:
            rows = c.execute(sql, args).fetchall()
    except sqlite3.Error as e:
        logger.warning("memory_welcome_dates_failed", error_type=type(e).__name__)
        return None
    welcomes = {d: w for d, w in rows if isinstance(w, str) and w}
    return welcomes, {d for d, _ in rows}


def stored_welcome_dates(
    service_data_dir: Path, member_dirs: Sequence[str]
) -> dict[str, str] | None:
    """``{member_dir: welcome_date}`` of the stored rows of ``member_dirs``
    (any hash: the dates the listing reads), None on a database error.
    Blocking; run it in a worker thread."""
    stored = _stored_welcome_dates(str(service_data_dir), member_dirs)
    return None if stored is None else stored[0]


async def list_members(service_data_dir: Path) -> list[MemberSummary]:
    """The person-level listing (:func:`list_members_checked`) alone."""
    return (await list_members_checked(service_data_dir))[0]


async def list_members_checked(
    service_data_dir: Path,
) -> tuple[list[MemberSummary], bool]:
    """Person-level view keyed by ``name_norm`` over 1:1 rooms only, and
    whether the room listing it was made from was whole.

    Not whole when the service's ``messages`` folder cannot be reached
    although rooms of it were indexed (no folder above it exists, or one on
    the way up cannot be listed: a drive away, for as long as it is away),
    or listing it failed (:func:`_list_members_with_gaps`): a person absent
    from such a listing may still be there, so a caller must not read her
    absence as "not found". A ``messages`` folder that is gone (the nearest
    folder above it that exists can be listed: ``messages/``, the service
    folder or the output root itself was deleted or moved) is a whole, empty
    listing, whatever
    the index holds: the stored rows stay, and the first listing after the
    folder is back is whole and full. A missing folder of a service with no
    stored row (nothing archived yet) is a whole, empty listing too. The
    index is the only record that rooms were there: with no stored row (a
    fresh index, or one that was lost) a folder that is away reads as
    nothing archived as well. What is stored from such a listing is keyed by
    the empty listing it was built from, and the first listing after the
    folder is back is whole and full. When the listing is read once more
    (below), both listings must be whole.

    Rooms of the same person are merged. ``subscription_start`` is the
    earliest welcome date across them (from the index cache), else the
    earliest stored subscription start. Reads folder names, side inputs and
    one cached column; never messages, except for a person none of whose
    rooms has a cached welcome date: her rooms with no stored index row at
    all (a fresh index) are built first, so a view is not built from a stored
    start her first messages would replace. A room another listing built
    between this listing's read of the stored rows and its check of the
    tried rooms has its welcome date read again
    (:func:`_list_members_with_gaps`), so that case gives her start. One case
    still returns the stored start once: a listing's build of her room is
    cancelled; the room is then remembered as tried (:func:`_try_for_listing`)
    while its worker thread still writes the row, so the re-read finds no
    row, and a view built from
    that listing is marked ``start_unsettled`` (``facts.get_person_facts``)
    and not stored. Not while a sync writes the
    service, not when the stored rows cannot be read, and never twice for the
    same data of a room in one process (a build that failed or wrote nothing
    is not tried again until her data changes). A room is remembered after
    its attempt, under the room's build lock, so a second listing that found
    the same room waits for that attempt and does not repeat it. When a gap
    room has a stored row afterwards (whichever listing built it),
    ``memory_members_settled`` (``rooms``: those rooms) is logged and the
    listing is read once more (folders from the scan just made). Otherwise
    ``memory_members_unsettled`` (``rooms``: the gap rooms) is logged and the
    first listing is returned: a build failed or wrote nothing, or the rows
    could not be read; such a person is listed with her stored start. On a
    settled index it is one listing: one folder scan, one load of the side
    inputs, and neither line.
    """
    out, gaps, whole = await asyncio.to_thread(
        _list_members_with_gaps, service_data_dir
    )
    if not gaps:
        return out, whole
    for gap in gaps:
        await _try_for_listing(service_data_dir, gap)
    stored = await asyncio.to_thread(
        _stored_welcome_dates, str(service_data_dir), [g.key[2] for g in gaps]
    )
    settled = len(stored[1]) if stored is not None else 0
    if not settled:
        logger.info("memory_members_unsettled", rooms=len(gaps))
        return out, whole
    logger.info("memory_members_settled", rooms=settled)
    again, again_whole = await asyncio.to_thread(
        _list_members_sync, service_data_dir, fresh_scan=False
    )
    return again, whole and again_whole


async def _try_for_listing(service_data_dir: Path, gap: _Gap) -> None:
    """Build one gap room for the listing unless a listing has tried it for
    the same data, then remember it as tried."""
    async with _room_lock(service_data_dir, gap.member_dir):
        if gap.key in _settle_tried:
            return
        try:
            await _member_index_locked(service_data_dir, gap.member_dir)
        finally:
            _remember_settle_tried(gap.key)


def _left_disk(service_dir: str, member_dir: str) -> bool:
    """Whether the room folder ``member_dir`` is not there now (its stat
    raises ``FileNotFoundError``); False when it is there or the stat raises
    another ``OSError`` (it may be there)."""
    try:
        (Path(service_dir) / member_dir).stat()
    except FileNotFoundError:
        return True
    except OSError:
        return False
    return False


def _prune(service_dir: str, present: set[str]) -> int:
    """Delete cache rows of rooms no longer on disk; returns rooms removed.

    A stored room the pass's listing (``present``) did not have is checked
    again first, one stat of its folder: a room on disk again by now (its
    folder back during the pass, or made by a later sync) keeps its rows,
    and so does one whose stat raised another ``OSError``
    (``memory_index_prune_kept``, info, ``rooms``). A pass that prunes
    nothing makes no stat.
    """
    try:
        with contextlib.closing(_connect()) as c, c:
            stored = {
                r[0]
                for r in c.execute(
                    "SELECT member_dir FROM member_index WHERE service_dir=?",
                    (service_dir,),
                )
            }
            missed = sorted(stored - present)
            gone = [d for d in missed if _left_disk(service_dir, d)]
            if len(gone) < len(missed):
                logger.info("memory_index_prune_kept", rooms=len(missed) - len(gone))
            for member_dir in gone:
                for table in ("member_index", "message_facts"):
                    c.execute(
                        f"DELETE FROM {table} WHERE service_dir=? AND member_dir=?",
                        (service_dir, member_dir),
                    )
    except sqlite3.Error as e:
        logger.warning("memory_index_prune_failed", error_type=type(e).__name__)
        return 0
    return len(gone)


async def build_all(service_data_dir: Path) -> int:
    """Rebuild every stale member index; returns how many were rebuilt.

    Members are built one by one (each under its single-flight lock), and the
    loop stops early once app shutdown begins. After a complete pass whose
    scan was ``ok``, cache rows of rooms no longer on disk are pruned (each
    room its listing missed is checked again first, :func:`_prune`); a pass
    whose ``messages/`` was not there (gone or away) or whose scan failed
    prunes nothing (``memory_index_prune_skipped``, ``reason``
    ``no_messages_dir`` / ``scan_failed``).
    """
    inputs = await asyncio.to_thread(_load_inputs, service_data_dir)
    dirs = [m for _, members in inputs.rooms for m in members]
    stop = shutdown_state.shutdown_event()
    built = 0
    service_dir = str(service_data_dir)
    for d in dirs:
        # A cancelled build_all may still finish writing the room that is in
        # flight (the thread cannot be interrupted) after the shutdown barrier.
        if stop.is_set():
            logger.info(
                "memory_index_build_all_stopped",
                reason="shutdown",
                rebuilt=built,
                remaining=len(dirs) - dirs.index(d),
            )
            return built
        async with keyed_lock(("memory_index", service_dir, str(d))):
            _, was_built = await asyncio.to_thread(
                _get_sync, service_data_dir, d, inputs
            )
        built += was_built

    pruned = 0
    if inputs.scan_ok:
        present = {_rel(service_data_dir, d) for d in dirs}
        pruned = await asyncio.to_thread(_prune, service_dir, present)
    else:
        # the scan's own state: ``scan_failed`` means another error than a
        # missing ``messages`` folder on every line that carries it; a gone
        # archive keeps its rows too (they cost nothing, and the pages need no
        # rebuild when the folder comes back)
        missing = inputs.scan in (_SCAN_GONE, _SCAN_AWAY)
        logger.info(
            "memory_index_prune_skipped",
            reason="no_messages_dir" if missing else "scan_failed",
        )
    solo = {
        _name_norm(d)
        for d in dirs
        if not _group_chat(inputs.service_id, d, inputs.room_sizes)
    }
    logger.info(
        "memory_index_birthdays",
        matched=len(solo & set(inputs.birthdays)),
        members=len(solo),
    )
    logger.info("memory_index_build_all", rebuilt=built, pruned=pruned)
    return built
