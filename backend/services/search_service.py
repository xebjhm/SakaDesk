"""Search service for Japanese fuzzy search over synced message content."""

import asyncio
import json
import multiprocessing
import re
import sqlite3
import threading
import time
import unicodedata
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from datetime import datetime, timezone
from html import escape as _html_escape, unescape
from pathlib import Path
from typing import (
    Any,
    Awaitable,
    Callable,
    Dict,
    Iterable,
    Iterator,
    List,
    Optional,
    Tuple,
)

import jaconv
import structlog
from pysaka.utils import sanitize_name

from backend.services import app_state
from backend.services.platform import get_app_data_dir
from backend.services.path_resolver import find_folder_by_id, get_output_dir
from backend.services.safe_paths import (
    blog_date,
    blog_folder_or_none,
    is_int_id,
    member_folder_or_none,
)
from backend.services.service_utils import (
    get_service_display_name,
    get_service_identifier,
)
from backend.services.message_visibility import is_hidden_message
from backend.services.shutdown_state import is_shutting_down
from backend.services.unread_summary import READ_STATE_KEY_PREFIX, _stored_state

logger = structlog.get_logger(__name__)


def _configure_connection(conn: sqlite3.Connection) -> None:
    """Apply the PRAGMAs every SQLite connection in this module must set.

    ``recursive_triggers=ON`` is required so the implicit DELETE performed by
    ``INSERT OR REPLACE`` fires the ``AFTER DELETE`` triggers that keep the
    external-content FTS5 tables (``search_fts`` / ``search_blogs_fts``) in
    sync.  With the SQLite default (OFF) those triggers do not fire on a
    replace, leaving ghost FTS rows that accumulate on every rebuild.
    """
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA recursive_triggers=ON")


_TAG_RE = re.compile(r"<[^<>]+>")
"""A tag. ``[^<>]`` cannot run past the next ``<``, so a run of unclosed ``<``
costs linear time (the old ``<[^>]+>`` was quadratic; security audit 2026-11-13)."""

MAX_INDEX_HTML_CHARS = 2 * 1024 * 1024
"""Characters of one blog's HTML that are indexed (about 25 times the longest real post).

Silent: this runs in the search build process, which has no logger."""


def _strip_html(html: str) -> str:
    """Strip HTML tags, decode entities, collapse whitespace (linear, capped input)."""
    text = _TAG_RE.sub(" ", html[:MAX_INDEX_HTML_CHARS])
    text = unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def _fts_phrase(text: str) -> str:
    """``text`` as one FTS5 string: a ``"`` inside is doubled, so it can never close
    the string or add an operator (report-hardening #48, audit 2026-11-13)."""
    return '"' + text.replace('"', '""') + '"'


def _like_contains(text: str) -> str:
    """A LIKE pattern matching ``text`` anywhere, with ``\\``, ``%`` and ``_`` literal.

    Use it with ``LIKE ? ESCAPE '\\'`` (report-hardening #49, audit 2026-11-13).
    """
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


class SearchQueryError(Exception):
    """A search cannot be answered: a query failed in SQLite, or the index is
    unfinished after a failed build. The answer is unknown, not empty."""


_BUILD_RETRY_FIRST_S = 60.0
"""Seconds an automatic full build waits after a first failure: it may be a passing one."""

_BUILD_RETRY_AFTER_S = 600.0
"""The same from the second failure in a row on."""

_DISCARD_INTERVAL_S = 600.0
"""Seconds between two automatic replacements of a damaged index file."""

_STATES_LOST_KEY = "read_states_lost"
"""``search_meta`` key: this file was made without all read states of the one before it.

While it is set (for the life of the file), the unread filter hides every room
without a ``read_states`` row; otherwise such a room counts as read. A room gets
its row back from :func:`_read_states_from_app_state` or when its chat is next saved.
"""


def _sqlite_code(e: Optional[BaseException]) -> int:
    """The primary SQLite result code of *e*; 0 when it has none."""
    return (getattr(e, "sqlite_errorcode", None) or 0) & 0xFF


def _error_codes(e: BaseException) -> Dict[str, Any]:
    """What a log may say about *e*: its type and SQLite code, never its text."""
    return {
        "error_type": type(e).__name__,
        "code": getattr(e, "sqlite_errorname", None),
    }


def _is_damage(e: BaseException) -> bool:
    """Whether *e*, or the error it was raised from, says the index file is damaged."""
    damage = (sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB)
    return _sqlite_code(e) in damage or _sqlite_code(e.__cause__) in damage


def _fetch_all(
    conn: sqlite3.Connection, sql: str, params: List[Any], stage: str
) -> List[Any]:
    """Every row of a search query.

    A failure is logged as ``search_query_failed`` (*stage* and error codes only:
    SQLite's own message can quote the query) and raised as :class:`SearchQueryError`.
    """
    try:
        return conn.execute(sql, params).fetchall()
    except Exception as e:
        logger.warning("search_query_failed", stage=stage, **_error_codes(e))
        raise SearchQueryError(stage) from e


def _find_archive_folder(base: Path, folder_id: Any, name: Any) -> Optional[Path]:
    """The ``<id> <name>`` folder of a room or member in *base*, or ``None``.

    The folder the SDK names for *name* wins; otherwise (the room was renamed)
    the one carrying *folder_id*, as ``path_resolver`` finds it. Raises
    ``OSError`` when the system refuses to look, which is not a missing folder.
    """
    try:
        named = base / f"{folder_id} {sanitize_name(str(name or ''))}"
        if named.is_dir():
            return named
        return find_folder_by_id(base, folder_id)
    except (FileNotFoundError, NotADirectoryError):
        return None


def _archive_folder(base: Path, folder_id: Any, name: Any) -> Optional[Path]:
    """:func:`_find_archive_folder`, with ``None`` also for a refused look."""
    try:
        return _find_archive_folder(base, folder_id, name)
    except OSError:
        return None


def _folder_label(folder: Path, folder_id: Any) -> str:
    """The name part of an ``<id> <name>`` folder."""
    return folder.name.removeprefix(f"{folder_id} ")


def _use_current_folder_names(results: List[Dict[str, Any]], output_dir: Path) -> None:
    """Give message results the names their folders have on disk now, in place.

    The dialog builds a chat's path from ``group_name`` and ``member_name``, and
    a room renamed since it was indexed has moved. A name whose folder is not
    found stays as indexed (counted as ``search_result_folder_missing``).
    """
    current: Dict[Tuple[Any, ...], Tuple[str, str]] = {}
    missing = 0
    for r in results:
        if r.get("result_type") != "message":
            continue
        gid, mid = r["group_id"], r["member_id"]
        stored = (r["group_name"], r["member_name"])
        key = (r["service"], gid, mid, *stored)
        if key not in current:
            messages_dir = (
                output_dir / get_service_display_name(r["service"]) / "messages"
            )
            group_name, member_name = stored
            group_dir = _archive_folder(messages_dir, gid, group_name)
            member_dir = None
            if group_dir is not None:
                group_name = _folder_label(group_dir, gid)
                member_dir = _archive_folder(group_dir, mid, member_name)
            if member_dir is None:
                missing += 1
            else:
                member_name = _folder_label(member_dir, mid)
            current[key] = (group_name, member_name)
        r["group_name"], r["member_name"] = current[key]
    renamed = sum(1 for key, names in current.items() if key[3:] != names)
    if renamed:
        logger.info("search_result_names_refreshed", count=renamed)
    if missing:
        logger.info("search_result_folder_missing", count=missing)


_READ_STATE_COLUMNS = (
    "service, group_id, member_id, last_read_id, read_count, revealed_ids, updated_at"
)
_READ_STATE_PATH_RE = re.compile(r"([^/]+)/messages/(\d+)\s[^/]*(?:/(\d+)\s.*)?")


def _read_states_from_app_state() -> List[Tuple[Any, ...]]:
    """``read_states`` rows made from the read states the app itself keeps. Blocking.

    ``read_states`` is only the search copy; the chats read and write the
    ``app_state`` rows ``read_state_<folder path>``. A path names the room and the
    member (member 0 for a group chat), as in the frontend's ``parseReadStatePath``.
    Two paths of one room (it was renamed) give one row: the higher read position
    and the revealed ids of both. Never raises: a room left out here stays hidden
    by the unread filter.
    """
    merged: Dict[Tuple[str, int, int], Tuple[int, set[int]]] = {}
    skipped = 0
    try:
        stored = app_state.get_all_conversations()
    except Exception as e:
        logger.warning("search_read_states_refill_failed", error_type=type(e).__name__)
        return []
    now = datetime.now(timezone.utc).isoformat()
    for key in stored:
        if not key.startswith(READ_STATE_KEY_PREFIX):
            continue
        rel = key.removeprefix(READ_STATE_KEY_PREFIX)
        path = _READ_STATE_PATH_RE.fullmatch(rel)
        service = get_service_identifier(path[1]) if path else None
        state = _stored_state(stored, rel)
        if path is None or service is None or state is None:
            skipped += 1
            continue
        last_read, revealed = state["lastReadId"], state["revealedIds"]
        ids = revealed if isinstance(revealed, list) else []
        room = (service, int(path[2]), int(path[3] or 0))
        known_last, known_ids = merged.get(room, (0, set()))
        merged[room] = (
            max(known_last, last_read if is_int_id(last_read) else 0),
            known_ids | {i for i in ids if is_int_id(i)},
        )
    logger.info("search_read_states_refilled", count=len(merged), skipped=skipped)
    return [
        (*room, last_read, 0, json.dumps(sorted(ids)), now)
        for room, (last_read, ids) in merged.items()
    ]


_ALIASES_PATH = Path(__file__).parent.parent / "data" / "search_aliases.json"

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS search_messages (
    rowid INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    service TEXT NOT NULL,
    group_id INTEGER NOT NULL,
    group_name TEXT NOT NULL,
    member_id INTEGER NOT NULL,
    member_name TEXT NOT NULL,
    timestamp TEXT,
    content TEXT,
    content_normalized TEXT,
    type TEXT DEFAULT 'text',
    UNIQUE(message_id, service)
);

CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    content,
    content_normalized,
    content=search_messages,
    content_rowid=rowid,
    tokenize="trigram"
);

CREATE TRIGGER IF NOT EXISTS search_ai AFTER INSERT ON search_messages BEGIN
    INSERT INTO search_fts(rowid, content, content_normalized)
    VALUES (new.rowid, new.content, new.content_normalized);
END;

CREATE TRIGGER IF NOT EXISTS search_ad AFTER DELETE ON search_messages BEGIN
    INSERT INTO search_fts(search_fts, rowid, content, content_normalized)
    VALUES ('delete', old.rowid, old.content, old.content_normalized);
END;

CREATE TRIGGER IF NOT EXISTS search_au AFTER UPDATE ON search_messages BEGIN
    INSERT INTO search_fts(search_fts, rowid, content, content_normalized)
    VALUES ('delete', old.rowid, old.content, old.content_normalized);
    INSERT INTO search_fts(rowid, content, content_normalized)
    VALUES (new.rowid, new.content, new.content_normalized);
END;

CREATE INDEX IF NOT EXISTS idx_search_service ON search_messages(service);
CREATE INDEX IF NOT EXISTS idx_search_member ON search_messages(service, group_id, member_id);
CREATE INDEX IF NOT EXISTS idx_search_timestamp ON search_messages(timestamp);
CREATE INDEX IF NOT EXISTS idx_search_msgid ON search_messages(message_id);

CREATE TABLE IF NOT EXISTS search_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS read_states (
    service TEXT NOT NULL,
    group_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    last_read_id INTEGER NOT NULL DEFAULT 0,
    read_count INTEGER NOT NULL DEFAULT 0,
    revealed_ids TEXT DEFAULT '[]',
    updated_at TEXT,
    PRIMARY KEY (service, group_id, member_id)
);

CREATE TABLE IF NOT EXISTS search_blogs (
    rowid INTEGER PRIMARY KEY AUTOINCREMENT,
    blog_id TEXT NOT NULL,
    service TEXT NOT NULL,
    member_id INTEGER NOT NULL,
    member_name TEXT NOT NULL,
    title TEXT,
    title_normalized TEXT,
    published_at TEXT,
    blog_url TEXT,
    content TEXT,
    content_normalized TEXT,
    UNIQUE(blog_id, service)
);

CREATE VIRTUAL TABLE IF NOT EXISTS search_blogs_fts USING fts5(
    title,
    title_normalized,
    content,
    content_normalized,
    content=search_blogs,
    content_rowid=rowid,
    tokenize="trigram"
);

CREATE TRIGGER IF NOT EXISTS search_blogs_ai AFTER INSERT ON search_blogs BEGIN
    INSERT INTO search_blogs_fts(rowid, title, title_normalized, content, content_normalized)
    VALUES (new.rowid, new.title, new.title_normalized, new.content, new.content_normalized);
END;

CREATE TRIGGER IF NOT EXISTS search_blogs_ad AFTER DELETE ON search_blogs BEGIN
    INSERT INTO search_blogs_fts(search_blogs_fts, rowid, title, title_normalized, content, content_normalized)
    VALUES ('delete', old.rowid, old.title, old.title_normalized, old.content, old.content_normalized);
END;

CREATE TRIGGER IF NOT EXISTS search_blogs_au AFTER UPDATE ON search_blogs BEGIN
    INSERT INTO search_blogs_fts(search_blogs_fts, rowid, title, title_normalized, content, content_normalized)
    VALUES ('delete', old.rowid, old.title, old.title_normalized, old.content, old.content_normalized);
    INSERT INTO search_blogs_fts(rowid, title, title_normalized, content, content_normalized)
    VALUES (new.rowid, new.title, new.title_normalized, new.content, new.content_normalized);
END;

CREATE INDEX IF NOT EXISTS idx_search_blogs_service ON search_blogs(service);
CREATE INDEX IF NOT EXISTS idx_search_blogs_member ON search_blogs(service, member_id);
CREATE INDEX IF NOT EXISTS idx_search_blogs_published ON search_blogs(published_at);
"""

_BATCH_SIZE = 500


def _migrate_add_type_column(conn: sqlite3.Connection) -> None:
    """Add 'type' column to search_messages if it doesn't exist."""
    cursor = conn.execute("PRAGMA table_info(search_messages)")
    columns = {row[1] for row in cursor.fetchall()}
    if "type" not in columns:
        conn.execute("ALTER TABLE search_messages ADD COLUMN type TEXT DEFAULT 'text'")
        conn.commit()
        logger.info("Migrated search_messages: added type column")


def _is_romaji(term: str, normalize_fn=None) -> bool:
    """Check if term is ASCII Latin that normalizes to different hiragana."""
    if normalize_fn is None:
        normalize_fn = SearchService._normalize_query
    return (
        term.isascii()
        and any(c.isalpha() for c in term)
        and normalize_fn(term) != term.lower()
    )


# ------------------------------------------------------------------
# Process-pool workers (run in a separate process, own GIL)
# ------------------------------------------------------------------
# These must be top-level functions (picklable) and fully self-contained:
# they open their own DB connections and pykakasi instances.


def _sanitize_for_kakasi_standalone(text: str) -> str:
    """Standalone copy of _sanitize_for_kakasi for process workers."""
    return "".join(
        " " if (ord(ch) > 0xFFFF or unicodedata.category(ch) == "Cc") else ch
        for ch in text
    )


def _normalize_with_readings_standalone(kakasi_inst: Any, text: str) -> str:
    """Standalone copy of _normalize_with_readings for process workers."""
    text = unicodedata.normalize("NFKC", text)
    text = _sanitize_for_kakasi_standalone(text)
    parts: list[str] = []
    for item in kakasi_inst.convert(text):
        parts.append(item["hira"])
    return "".join(parts)


def _count_skip(skipped: Dict[str, int], what: str, reason: str) -> None:
    """Count one thing an index worker left out, as ``<what>:<reason>``.

    The parent logs the counts (:func:`_log_skips`): a spawned worker has no
    structlog setup. *reason* is an error type or a code, never a name or path.
    """
    key = f"{what}:{reason}"
    skipped[key] = skipped.get(key, 0) + 1


class _IndexStats(tuple[int, int]):
    """The two counts an index worker returns, plus *skipped*: what it left out
    (:func:`_count_skip`), and *unread*: the members to index again (message updates
    only). Attributes, so the counts still unpack as a pair; they survive the
    pickling back from the worker process.
    """

    skipped: Dict[str, int]
    unread: List[Tuple[Any, Any]]


def _index_stats(
    first: int,
    second: int,
    skipped: Dict[str, int],
    unread: Iterable[Tuple[Any, Any]] = (),
) -> _IndexStats:
    stats = _IndexStats((first, second))
    stats.skipped = skipped
    stats.unread = list(unread)
    return stats


class IndexedCount(int):
    """What ``SearchService.index_members`` returns: the number of messages indexed.

    *unread* holds the ``(group_id, member_id)`` of members whose messages could
    not be read this time, so their index update is still owed.
    """

    unread: frozenset[Tuple[Any, Any]] = frozenset()


def _log_skips(job: str, stats: Tuple[int, int]) -> None:
    """Log what the worker of *stats* left out, if anything (parent process only)."""
    skipped: Dict[str, int] = getattr(stats, "skipped", {})
    if skipped:
        logger.warning(
            "search_index_skipped",
            job=job,
            count=sum(skipped.values()),
            reasons=dict(skipped),
        )


def _read_json_object(
    path: Path, what: str, skipped: Dict[str, int]
) -> Optional[Dict[str, Any]]:
    """The JSON object in *path*; ``None``, counted in *skipped*, if it cannot be read."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        _count_skip(skipped, what, type(e).__name__)
        return None
    if not isinstance(data, dict):
        _count_skip(skipped, what, "not_an_object")
        return None
    return data


def _message_rows(
    data: Dict[str, Any], skipped: Dict[str, int]
) -> Iterator[Dict[str, Any]]:
    """The message objects of one ``messages.json`` that can be indexed.

    One without an ``int`` id, or with a value SQLite cannot store, is counted
    and left out: its insert would fail and take the whole build with it.
    """
    messages = data.get("messages", [])
    if not isinstance(messages, list):
        _count_skip(skipped, "messages_file", "not_a_list")
        return
    for msg in messages:
        if (
            isinstance(msg, dict)
            and is_int_id(msg.get("id"))
            and isinstance(msg.get("content"), (str, type(None)))
            and not any(
                isinstance(msg.get(k), (dict, list)) for k in ("timestamp", "type")
            )
        ):
            yield msg
        else:
            _count_skip(skipped, "message", "bad_record")


def _read_blog_post(
    path: Path, entry: Dict[str, Any], skipped: Dict[str, int]
) -> Optional[Dict[str, Any]]:
    """One ``blog.json``; ``None``, counted in *skipped*, if it cannot be indexed.

    *entry* is its line in the blog index, which stands in for a missing title or url.
    """
    data = _read_json_object(path, "blog_file", skipped)
    if data is None:
        return None
    meta, content = data.get("meta", {}), data.get("content", {})
    if (
        isinstance(meta, dict)
        and isinstance(content, dict)
        and isinstance(content.get("html", ""), str)
        and all(
            isinstance(meta.get(key, entry.get(key)), (str, type(None)))
            for key in ("title", "url")
        )
    ):
        return data
    _count_skip(skipped, "blog_file", "bad_record")
    return None


def _normalize_or_keep(
    kakasi_inst: Any, text: str, what: str, skipped: Dict[str, int]
) -> str:
    """The reading of *text*; *text* itself, with the failure counted, if that fails."""
    try:
        return _normalize_with_readings_standalone(kakasi_inst, text)
    except Exception as e:
        _count_skip(skipped, what, type(e).__name__)
        return text


def _build_full_index_process(db_path_str: str, output_dir_str: str) -> int:
    """:func:`_build_full_index_process_stats` returning only the message count."""
    return _build_full_index_process_stats(db_path_str, output_dir_str)[0]


def _build_full_index_process_stats(
    db_path_str: str, output_dir_str: str
) -> _IndexStats:
    """Full message + blog index build. Runs in a **separate process** so
    pykakasi CPU work cannot hold the main process's GIL.

    Opens its own SQLite connection (WAL mode) and pykakasi instance.
    Returns ``(messages indexed, blog index entries refused)`` with what could
    not be read as ``.skipped`` (:class:`_IndexStats`). An unreadable file does
    not make the build unfinished: one bad file would otherwise rebuild the whole
    index for ever. The parent logs both, as a spawned worker has no structlog
    setup.
    """
    import pykakasi

    kakasi = pykakasi.kakasi()
    db_path = Path(db_path_str)
    output_dir = Path(output_dir_str)

    if not output_dir.exists():
        return _index_stats(0, 0, {})

    skipped: Dict[str, int] = {}

    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA busy_timeout=30000")
    _configure_connection(conn)
    conn.executescript(_SCHEMA_SQL)
    _migrate_add_type_column(conn)

    # Full rebuild-over-existing: clear stale rows so INSERT OR REPLACE cannot
    # leave orphaned FTS entries (belt-and-suspenders alongside
    # recursive_triggers=ON, which also fires the delete triggers on replace).
    # The completion marker goes in the same transaction: if this build is cut
    # short, the next search or sync sees an unfinished index and builds again.
    conn.execute("DELETE FROM search_messages")
    conn.execute("DELETE FROM search_blogs")
    conn.execute("DELETE FROM search_meta WHERE key = 'last_full_build'")
    conn.commit()

    count = 0
    batch: list[Tuple[Any, ...]] = []

    for service_dir in output_dir.iterdir():
        if not service_dir.is_dir():
            continue

        service_id = get_service_identifier(service_dir.name)
        if service_id is None:
            continue

        messages_dir = service_dir / "messages"
        if not messages_dir.exists():
            continue

        for group_dir in messages_dir.iterdir():
            if not group_dir.is_dir():
                continue
            parts = group_dir.name.split(" ", 1)
            if len(parts) != 2:
                continue
            try:
                gid = int(parts[0])
            except ValueError:
                continue
            g_name = parts[1]

            for member_dir in group_dir.iterdir():
                if not member_dir.is_dir():
                    continue
                m_parts = member_dir.name.split(" ", 1)
                if len(m_parts) != 2:
                    continue
                try:
                    mid = int(m_parts[0])
                except ValueError:
                    continue
                m_name = m_parts[1]

                msg_file = member_dir / "messages.json"
                if not msg_file.exists():
                    continue

                data = _read_json_object(msg_file, "messages_file", skipped)
                if data is None:
                    continue

                for msg in _message_rows(data, skipped):
                    if is_hidden_message(msg):
                        continue
                    content = msg.get("content")
                    if content is None:
                        continue
                    normalized = _normalize_or_keep(
                        kakasi, content, "message_reading", skipped
                    )
                    batch.append(
                        (
                            msg.get("id"),
                            service_id,
                            gid,
                            g_name,
                            mid,
                            m_name,
                            msg.get("timestamp"),
                            content,
                            normalized,
                            msg.get("type", "text"),
                        )
                    )
                    if len(batch) >= _BATCH_SIZE:
                        conn.executemany(
                            "INSERT OR REPLACE INTO search_messages "
                            "(message_id, service, group_id, group_name, member_id, member_name, "
                            "timestamp, content, content_normalized, type) "
                            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                            batch,
                        )
                        conn.commit()
                        count += len(batch)
                        batch.clear()

    if batch:
        conn.executemany(
            "INSERT OR REPLACE INTO search_messages "
            "(message_id, service, group_id, group_name, member_id, member_name, "
            "timestamp, content, content_normalized, type) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            batch,
        )
        conn.commit()
        count += len(batch)
        batch.clear()

    # Blog index
    blog_count, blogs_refused = _build_blog_index_process(
        conn, kakasi, output_dir, skipped
    )

    now = datetime.now(timezone.utc).isoformat()
    conn.execute(
        "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
        ("last_full_build", now),
    )
    conn.execute(
        "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
        ("index_message_count", str(count)),
    )
    conn.execute(
        "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
        ("index_blog_count", str(blog_count)),
    )
    conn.commit()
    conn.close()
    return _index_stats(count, blogs_refused, skipped)


def _build_blog_index_process(
    conn: sqlite3.Connection,
    kakasi_inst: Any,
    output_dir: Path,
    skipped: Dict[str, int],
) -> tuple[int, int]:
    """Blog index build inside the worker process (called by _build_full_index_process_stats).

    Returns ``(blogs indexed, index entries refused as unsafe folder names)``;
    it logs nothing about the refusals (the parent does). What cannot be read
    is counted in *skipped*.
    """
    refused = 0
    count = 0
    batch: list[Tuple[Any, ...]] = []

    for service_dir in output_dir.iterdir():
        if not service_dir.is_dir():
            continue

        try:
            service_id = get_service_identifier(service_dir.name)
        except Exception:
            continue
        if service_id is None:
            continue

        blogs_dir = service_dir / "blogs"
        index_file = blogs_dir / "index.json"
        if not index_file.exists():
            continue

        index_data = _read_json_object(index_file, "blog_index", skipped)
        if index_data is None:
            continue

        for member_id_str, member_info in index_data.get("members", {}).items():
            if member_info.get("blogs_removed", False):
                continue
            try:
                member_id = int(member_id_str)
            except ValueError:
                continue

            member_name = member_info.get("name", "")
            for entry in member_info.get("blogs", []):
                blog_id = entry.get("id")
                if blog_id is None:
                    continue

                published_at = entry.get("published_at", "")
                date_prefix = blog_date(published_at)

                blog_dir = blog_folder_or_none(
                    blogs_dir, member_name, str(blog_id), date_prefix
                )
                if blog_dir is None:
                    refused += 1
                    continue
                blog_json_path = blog_dir / "blog.json"
                if not blog_json_path.exists():
                    continue

                blog_data = _read_blog_post(blog_json_path, entry, skipped)
                if blog_data is None:
                    continue

                meta = blog_data.get("meta", {})
                html_content = blog_data.get("content", {}).get("html", "")
                title = meta.get("title", entry.get("title", ""))
                blog_url = meta.get("url", entry.get("url", ""))
                plain_content = _strip_html(html_content)
                content_normalized = _normalize_or_keep(
                    kakasi_inst, plain_content, "blog_reading", skipped
                )
                title_normalized = (
                    _normalize_or_keep(kakasi_inst, title, "blog_reading", skipped)
                    if title
                    else ""
                )

                batch.append(
                    (
                        str(blog_id),
                        service_id,
                        member_id,
                        member_name,
                        title,
                        title_normalized,
                        published_at,
                        blog_url,
                        plain_content,
                        content_normalized,
                    )
                )
                if len(batch) >= _BATCH_SIZE:
                    conn.executemany(
                        "INSERT OR REPLACE INTO search_blogs "
                        "(blog_id, service, member_id, member_name, title, title_normalized, "
                        "published_at, blog_url, content, content_normalized) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        batch,
                    )
                    conn.commit()
                    count += len(batch)
                    batch.clear()

    if batch:
        conn.executemany(
            "INSERT OR REPLACE INTO search_blogs "
            "(blog_id, service, member_id, member_name, title, title_normalized, "
            "published_at, blog_url, content, content_normalized) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            batch,
        )
        conn.commit()
        count += len(batch)

    return count, refused


def _index_blogs_for_service_process(
    db_path_str: str, output_dir_str: str, service: str
) -> int:
    """:func:`_index_blogs_for_service_process_stats` returning only the indexed count."""
    return _index_blogs_for_service_process_stats(db_path_str, output_dir_str, service)[
        0
    ]


def _index_blogs_for_service_process_stats(
    db_path_str: str, output_dir_str: str, service: str
) -> _IndexStats:
    """Incremental blog index for one service. Runs in a separate process.

    Returns ``(blogs indexed, index entries refused as unsafe folder names)``
    with what could not be read as ``.skipped`` (:class:`_IndexStats`).
    The parent logs both (a spawned worker has no structlog setup).
    """
    import pykakasi

    kakasi = pykakasi.kakasi()
    db_path = Path(db_path_str)
    output_dir = Path(output_dir_str)

    if not output_dir.exists():
        return _index_stats(0, 0, {})

    # Find the service display directory
    service_dir = None
    for d in output_dir.iterdir():
        if d.is_dir():
            try:
                if get_service_identifier(d.name) == service:
                    service_dir = d
                    break
            except Exception:
                continue
    if not service_dir:
        return _index_stats(0, 0, {})

    blogs_dir = service_dir / "blogs"
    index_path = blogs_dir / "index.json"
    if not blogs_dir.is_dir() or not index_path.exists():
        return _index_stats(0, 0, {})

    skipped: Dict[str, int] = {}
    index_data = _read_json_object(index_path, "blog_index", skipped)
    if index_data is None:
        return _index_stats(0, 0, skipped)

    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA busy_timeout=30000")
    _configure_connection(conn)
    conn.executescript(_SCHEMA_SQL)
    _migrate_add_type_column(conn)

    # Get already-indexed blog IDs for this service
    existing_ids: set[str] = set()
    for row in conn.execute(
        "SELECT blog_id FROM search_blogs WHERE service = ?", (service,)
    ):
        existing_ids.add(row[0])

    refused = 0
    total = 0
    batch: list[Tuple[Any, ...]] = []

    for member_id_str, member_info in index_data.get("members", {}).items():
        if member_info.get("blogs_removed", False):
            continue
        try:
            member_id = int(member_id_str)
        except ValueError:
            continue

        member_name = member_info.get("name", "")
        member_dir = member_folder_or_none(blogs_dir, member_name)
        if member_dir is None:
            refused += 1
            continue
        if not member_dir.is_dir():
            continue

        for entry in member_info.get("blogs", []):
            blog_id = entry.get("id")
            if blog_id is None or str(blog_id) in existing_ids:
                continue

            published_at = entry.get("published_at", "")
            date_prefix = blog_date(published_at)

            blog_dir = blog_folder_or_none(
                blogs_dir, member_name, str(blog_id), date_prefix
            )
            if blog_dir is None:
                refused += 1
                continue
            blog_json_path = blog_dir / "blog.json"
            if not blog_json_path.exists():
                continue

            blog_data = _read_blog_post(blog_json_path, entry, skipped)
            if blog_data is None:
                continue

            html_content = blog_data.get("content", {}).get("html", "")
            if not html_content:
                continue

            meta = blog_data.get("meta", {})
            title = meta.get("title", entry.get("title", ""))
            blog_url = meta.get("url", entry.get("url", ""))
            plain_content = _strip_html(html_content)
            content_normalized = _normalize_or_keep(
                kakasi, plain_content, "blog_reading", skipped
            )
            title_normalized = (
                _normalize_or_keep(kakasi, title, "blog_reading", skipped)
                if title
                else ""
            )

            batch.append(
                (
                    str(blog_id),
                    service,
                    member_id,
                    member_name,
                    title,
                    title_normalized,
                    published_at,
                    blog_url,
                    plain_content,
                    content_normalized,
                )
            )
            if len(batch) >= _BATCH_SIZE:
                conn.executemany(
                    "INSERT OR REPLACE INTO search_blogs "
                    "(blog_id, service, member_id, member_name, title, title_normalized, "
                    "published_at, blog_url, content, content_normalized) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    batch,
                )
                conn.commit()
                total += len(batch)
                batch.clear()

    if batch:
        conn.executemany(
            "INSERT OR REPLACE INTO search_blogs "
            "(blog_id, service, member_id, member_name, title, title_normalized, "
            "published_at, blog_url, content, content_normalized) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            batch,
        )
        conn.commit()
        total += len(batch)

    conn.close()
    return _index_stats(total, refused, skipped)


def _index_members_process(
    db_path_str: str,
    output_dir_str: str,
    members_json: str,
    service: str,
    full_scan_json: str = "[]",
) -> int:
    """:func:`_index_members_process_stats` returning only the indexed count."""
    return _index_members_process_stats(
        db_path_str, output_dir_str, members_json, service, full_scan_json
    )[0]


def _index_members_process_stats(
    db_path_str: str,
    output_dir_str: str,
    members_json: str,
    service: str,
    full_scan_json: str = "[]",
) -> _IndexStats:
    """Incremental message index for changed members. Runs in a separate process.

    Returns ``(indexed, hidden_purged)``; ``.skipped`` (:class:`_IndexStats`)
    counts rooms whose folder or file is missing and what could not be read.
    ``.unread`` lists the ``(group_id, member_id)`` of members to try again: all of
    them when the output folder is missing (an unplugged drive), else those whose
    ``messages.json`` is locked or broken. A member without a folder or file is
    only counted: there is nothing to come back for.

    *members_json* is a JSON-encoded list of ``[group_dict, member_dict]`` pairs
    (dicts cannot be passed directly to a process pool, but JSON strings can).

    *full_scan_json* is a JSON-encoded list of ``[group_id, member_id]`` pairs.
    Those members bypass the ``MAX(message_id)`` watermark and index every
    message whose id is not yet present for them. This is needed for messages
    merged in below the watermark (pre-subscription backfill); all other
    members keep the watermark behaviour. For those members, rows already
    indexed for messages that are now hidden (withdrawn after indexing) are
    deleted, so search matches the chat; ``hidden_purged`` counts them.
    Hidden messages are never indexed.

    Folders are found by id (:func:`_archive_folder`), rows carry the folder's
    names, and a member's older rows are renamed when their folder was.
    """
    import pykakasi

    kakasi = pykakasi.kakasi()
    db_path = Path(db_path_str)
    output_dir = Path(output_dir_str)

    members: list[list] = json.loads(members_json)
    if not output_dir.exists():
        return _index_stats(
            0,
            0,
            {"output_folder:missing": 1},
            [(group.get("id"), member.get("id")) for group, member in members],
        )

    full_scan: set[tuple[Any, Any]] = {
        (pair[0], pair[1]) for pair in json.loads(full_scan_json)
    }

    service_display = get_service_display_name(service)

    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA busy_timeout=30000")
    _configure_connection(conn)
    conn.executescript(_SCHEMA_SQL)
    _migrate_add_type_column(conn)

    # Batch query: max indexed message_id and the names in use, per member
    max_indexed_ids: dict[tuple, int] = {}
    indexed_names: dict[tuple, set[tuple[str, str]]] = {}
    for row in conn.execute(
        "SELECT group_id, member_id, MAX(message_id), MIN(group_name), "
        "MIN(member_name), MAX(group_name), MAX(member_name) FROM search_messages "
        "WHERE service = ? GROUP BY group_id, member_id",
        (service,),
    ):
        max_indexed_ids[(row[0], row[1])] = row[2]
        indexed_names[(row[0], row[1])] = {(row[3], row[4]), (row[5], row[6])}

    messages_dir = output_dir / service_display / "messages"
    count = 0
    purged = 0
    batch: list[Tuple[Any, ...]] = []
    skipped: Dict[str, int] = {}
    unread: list[Tuple[Any, Any]] = []

    for group_dict, member_dict in members:
        gid = group_dict.get("id")
        g_name = group_dict.get("name", "")
        mid = member_dict.get("id")
        m_name = member_dict.get("name", "")
        purge_ids: list[Any] = []

        if (gid, mid) in full_scan:
            # Ignore the watermark; skip only ids already indexed for the member.
            max_indexed_id = 0
            already_indexed = {
                row[0]
                for row in conn.execute(
                    "SELECT message_id FROM search_messages "
                    "WHERE service = ? AND group_id = ? AND member_id = ?",
                    (service, gid, mid),
                )
            }
        else:
            max_indexed_id = max_indexed_ids.get((gid, mid), 0)
            already_indexed = set()

        try:
            group_dir = _find_archive_folder(messages_dir, gid, g_name)
            member_dir = (
                _find_archive_folder(group_dir, mid, m_name) if group_dir else None
            )
        except OSError as e:
            _count_skip(skipped, "room", type(e).__name__)
            unread.append((gid, mid))
            continue
        if group_dir is None or member_dir is None:
            _count_skip(skipped, "room", "folder_missing")
            continue
        g_name = _folder_label(group_dir, gid)
        m_name = _folder_label(member_dir, mid)
        if indexed_names.get((gid, mid), {(g_name, m_name)}) != {(g_name, m_name)}:
            conn.execute(
                "UPDATE search_messages SET group_name = ?, member_name = ? "
                "WHERE service = ? AND group_id = ? AND member_id = ?",
                (g_name, m_name, service, gid, mid),
            )
            conn.commit()

        msg_file = member_dir / "messages.json"
        if not msg_file.exists():
            _count_skip(skipped, "room", "file_missing")
            continue

        data = _read_json_object(msg_file, "messages_file", skipped)
        if data is None or not isinstance(data.get("messages", []), list):
            unread.append((gid, mid))
        if data is None:
            continue

        for msg in _message_rows(data, skipped):
            if is_hidden_message(msg):
                # already_indexed is only filled for full-scan members.
                if msg.get("id") in already_indexed:
                    purge_ids.append(msg.get("id"))
                continue
            msg_id = msg["id"]
            if msg_id <= max_indexed_id or msg_id in already_indexed:
                continue
            content = msg.get("content")
            if content is None:
                continue
            normalized = _normalize_or_keep(kakasi, content, "message_reading", skipped)
            batch.append(
                (
                    msg_id,
                    service,
                    gid,
                    g_name,
                    mid,
                    m_name,
                    msg.get("timestamp"),
                    content,
                    normalized,
                    msg.get("type", "text"),
                )
            )
            if len(batch) >= _BATCH_SIZE:
                conn.executemany(
                    "INSERT OR REPLACE INTO search_messages "
                    "(message_id, service, group_id, group_name, member_id, member_name, "
                    "timestamp, content, content_normalized, type) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    batch,
                )
                conn.commit()
                count += len(batch)
                batch.clear()

        if purge_ids:
            # A plain DELETE fires search_ad, which drops the FTS entry too.
            conn.executemany(
                "DELETE FROM search_messages WHERE service = ? AND group_id = ? "
                "AND member_id = ? AND message_id = ?",
                [(service, gid, mid, i) for i in purge_ids],
            )
            conn.commit()
            purged += len(purge_ids)

    if batch:
        conn.executemany(
            "INSERT OR REPLACE INTO search_messages "
            "(message_id, service, group_id, group_name, member_id, member_name, "
            "timestamp, content, content_normalized, type) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            batch,
        )
        conn.commit()
        count += len(batch)

    now = datetime.now(timezone.utc).isoformat()
    conn.execute(
        "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
        (
            "last_incremental_index",
            f"{now} service={service} new={count} hidden_purged={purged}",
        ),
    )
    conn.commit()
    conn.close()
    return _index_stats(count, purged, skipped, unread)


class SearchService:
    """FTS5-backed search index for message content with Japanese normalization."""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._conn: Optional[sqlite3.Connection] = None
        self._read_conn: Optional[sqlite3.Connection] = None
        self._building = False
        self._build_lock = asyncio.Lock()
        # Writer executor — single-threaded (SQLite allows one writer)
        self._write_executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="search-write"
        )
        # Reader executor — single-threaded (reads are fast, <100ms)
        # Uses a separate connection so reads never block behind writes.
        self._read_executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="search-read"
        )
        # Build executor — separate **process** so pykakasi CPU work runs
        # under its own GIL and cannot block the event loop. It starts by
        # spawn on every platform (Windows' only method): forking this
        # multi-threaded process can deadlock the child.
        self._build_executor = self._new_build_pool()
        # Guards the build pool against shutdown (another thread): once _closed
        # is set, no job is submitted and no new pool may appear.
        self._pool_lock = threading.Lock()
        self._closed = False
        # The last full build that failed (monotonic time; None after a good one).
        self._build_failed_at: Optional[float] = None
        self._build_failures = 0
        # The index file is damaged: the next build replaces it first.
        self._damaged = False
        self._discarded_at: Optional[float] = None
        # Services a full build was started for because they had no rows.
        self._missing_tried: set[str] = set()
        # Legacy alias kept for any code that still references _executor
        self._executor = self._write_executor
        self._kakasi: Any = None
        self._kakasi_lock = threading.Lock()
        self._aliases: Dict[str, Any] = self._load_aliases()

    # ------------------------------------------------------------------
    # Build worker pool
    # ------------------------------------------------------------------

    @staticmethod
    def _new_build_pool() -> ProcessPoolExecutor:
        return ProcessPoolExecutor(
            max_workers=1, mp_context=multiprocessing.get_context("spawn")
        )

    def _replace_broken_pool(self, broken: ProcessPoolExecutor) -> bool:
        """Swap *broken* for a new pool; ``False`` (nothing swapped) once shutting down.

        A job that broke together with others finds the pool already swapped.
        """
        with self._pool_lock:
            if self._closed or is_shutting_down():
                logger.info("search_build_pool_not_replaced", reason="shutting_down")
                return False
            if self._build_executor is broken:
                broken.shutdown(wait=False)
                self._build_executor = self._new_build_pool()
                logger.warning("search_build_pool_replaced")
            return True

    async def _run_in_build_pool(
        self, func: Callable[..., _IndexStats], *args: Any
    ) -> _IndexStats:
        """Run an index job in the worker process.

        A pool whose worker died refuses every later job, so it is replaced and
        the job is tried once more (index jobs are safe to repeat). A second
        ``BrokenProcessPool`` is raised, and so is any job once closed.
        """
        pool = self._build_executor
        try:
            return await self._submit_build_job(func, *args)
        except BrokenProcessPool:
            if not self._replace_broken_pool(pool):
                raise
        return await self._submit_build_job(func, *args)

    def _submit_build_job(
        self, func: Callable[..., _IndexStats], *args: Any
    ) -> Awaitable[_IndexStats]:
        """Submit to the build pool, unless shutdown has already listed its workers.

        The submit starts the worker process, so holding the lock over both
        means shutdown sees every worker there will ever be.
        """
        with self._pool_lock:
            if self._closed:
                logger.info("search_index_job_refused", reason="closed")
                raise RuntimeError("search service is closed")
            return asyncio.get_running_loop().run_in_executor(
                self._build_executor, func, *args
            )

    # ------------------------------------------------------------------
    # Connection
    # ------------------------------------------------------------------

    def _get_conn(self) -> sqlite3.Connection:
        """Get the write connection (used by write executor only)."""
        if self._conn is None:
            self._conn = self._open_conn()
        return self._conn

    def _open_conn(self, path: Optional[Path] = None) -> sqlite3.Connection:
        """A new connection to the index (or to *path*), ready for use.

        One that cannot be set up is closed.
        """
        path = path or self._db_path
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(path))
        try:
            _configure_connection(conn)
            conn.executescript(_SCHEMA_SQL)
            _migrate_add_type_column(conn)
        except BaseException:
            conn.close()
            raise
        return conn

    def _get_read_conn(self) -> sqlite3.Connection:
        """Get the read connection (used by read executor only).

        Separate from the write connection so reads never block behind
        writes.  SQLite WAL mode allows concurrent readers.
        """
        if self._read_conn is None:
            self._read_conn = self._open_conn()
        return self._read_conn

    # ------------------------------------------------------------------
    # Kakasi lazy init
    # ------------------------------------------------------------------

    def _get_kakasi(self) -> Any:
        with self._kakasi_lock:
            if self._kakasi is None:
                import pykakasi

                self._kakasi = pykakasi.kakasi()
                logger.info("pykakasi initialized")
            return self._kakasi

    def _warm_dictionary(self) -> None:
        """Load the dictionary ahead of the first search (read executor)."""
        try:
            self._get_kakasi()
        except Exception as e:
            logger.warning("search_dictionary_failed", error_type=type(e).__name__)

    # ------------------------------------------------------------------
    # Text normalization
    # ------------------------------------------------------------------

    @staticmethod
    def _normalize_query(query: str) -> str:
        text = unicodedata.normalize("NFKC", query)
        # Convert romaji to hiragana if query is ASCII Latin
        if text.isascii() and any(c.isalpha() for c in text):
            text = jaconv.alphabet2kana(text.lower())
        # Katakana → hiragana
        chars: list[str] = []
        for ch in text:
            cp = ord(ch)
            if 0x30A1 <= cp <= 0x30F6:
                chars.append(chr(cp - 0x60))
            else:
                chars.append(ch)
        return "".join(chars)

    @staticmethod
    def _sanitize_for_kakasi(text: str) -> str:
        """Replace characters that trigger pykakasi's duplication bug with space.

        pykakasi duplicates the preceding character when it encounters:
        - Control characters (Unicode Cc: ``\\n``, ``\\r``, ``\\t``, …)
        - Supplementary-plane characters (code points > U+FFFF: emoji, etc.)

        Replacing them with space prevents false adjacency
        (e.g. "ね💕素" → "ね す", "ね\\n素" → "ね す" instead of "ねねす").
        """
        return "".join(
            " " if (ord(ch) > 0xFFFF or unicodedata.category(ch) == "Cc") else ch
            for ch in text
        )

    def _normalize_with_readings(self, text: str) -> str:
        text = unicodedata.normalize("NFKC", text)
        text = self._sanitize_for_kakasi(text)
        kakasi = self._get_kakasi()
        parts: list[str] = []
        for item in kakasi.convert(text):
            parts.append(item["hira"])
        return "".join(parts)

    # ------------------------------------------------------------------
    # Alias dictionary
    # ------------------------------------------------------------------

    @staticmethod
    def _load_aliases() -> Dict[str, Any]:
        if _ALIASES_PATH.exists():
            try:
                with open(_ALIASES_PATH, "r", encoding="utf-8") as f:
                    result: Dict[str, Any] = json.load(f)
                    return result
            except Exception as e:
                logger.warning("Failed to load search aliases", error=str(e))
        return {"term_aliases": {}, "member_nicknames": {}}

    def _expand_query(self, query: str) -> List[str]:
        terms = [query]
        normalized = self._normalize_query(query)
        aliases = self._aliases.get("term_aliases", {})
        for key, values in aliases.items():
            key_norm = self._normalize_query(key)
            targets = values if isinstance(values, list) else [values]
            if normalized == key_norm:
                terms.extend(targets)
            else:
                for target in targets:
                    if normalized == self._normalize_query(target):
                        terms.append(key)
                        terms.extend(t for t in targets if t != target)
                        break
        seen: set[str] = set()
        deduped: list[str] = []
        for t in terms:
            if t not in seen:
                seen.add(t)
                deduped.append(t)
        return deduped

    def _resolve_nickname(self, query: str) -> Optional[Dict[str, Any]]:
        normalized = self._normalize_query(query)
        nicknames: Dict[str, Any] = self._aliases.get("member_nicknames", {})
        for nickname, info in nicknames.items():
            if self._normalize_query(nickname) == normalized:
                result: Dict[str, Any] = info
                return result
        return None

    # ------------------------------------------------------------------
    # Snippet generation (Python-based, avoids FTS5 context issues)
    # ------------------------------------------------------------------

    @staticmethod
    def _mark_spans(text: str, spans: Iterable[Tuple[int, int, str]]) -> str:
        """``text`` HTML-escaped, with each ``(start, length, cls)`` span in ``<mark>``.

        Snippets are rendered as HTML (``SearchResultItem``) and archived text is
        remote content: a ``<`` in it must stay text, and only these marks may be
        markup (security audit 2026-11-13). Spans apply in start order; an empty
        span, one outside ``text`` or one overlapping an earlier span is skipped.
        """
        out: List[str] = []
        pos = 0
        for start, length, cls in sorted(spans, key=lambda s: s[0]):
            if length <= 0 or start < pos or start + length > len(text):
                continue
            cls_attr = f' class="{cls}"' if cls else ""
            out.append(_html_escape(text[pos:start], quote=False))
            matched = _html_escape(text[start : start + length], quote=False)
            out.append(f"<mark{cls_attr}>{matched}</mark>")
            pos = start + length
        out.append(_html_escape(text[pos:], quote=False))
        return "".join(out)

    @staticmethod
    def _build_snippet(
        content: str, idx: int, match_len: int, max_len: int, mark_cls: str = ""
    ) -> str:
        """Build an escaped snippet with context around a match at *idx* (``_mark_spans``)."""
        ctx = max_len - match_len
        start = max(0, idx - ctx // 2)
        end = min(len(content), idx + match_len + ctx // 2)

        prefix = "..." if start > 0 else ""
        suffix = "..." if end < len(content) else ""

        snippet = SearchService._mark_spans(
            content[start:end], [(idx - start, match_len, mark_cls)]
        )
        return f"{prefix}{snippet}{suffix}"

    def _make_multi_word_snippet(
        self,
        content: str,
        words: List[str],
        content_normalized: str = "",
        max_len: int = 80,
    ) -> str:
        """Generate a snippet highlighting ALL words for multi-word queries."""
        if not content:
            return ""

        lower_content = content.lower()

        # Find match positions for all words: list of (idx, length, mark_cls)
        matches: List[Tuple[int, int, str]] = []
        for word in words:
            norm_word = self._normalize_query(word)
            is_word_romaji = (
                word.isascii()
                and any(c.isalpha() for c in word)
                and norm_word != word.lower()
            )
            # Try exact match (always yellow)
            idx = lower_content.find(word.lower())
            if idx != -1:
                matches.append((idx, len(word), ""))
                continue
            # Try normalized in original — reading class for romaji
            if norm_word != word.lower():
                idx = lower_content.find(norm_word)
                if idx != -1:
                    cls = "reading" if is_word_romaji else ""
                    matches.append((idx, len(norm_word), cls))
                    continue
            # Try reading match
            if content_normalized and norm_word:
                idx = content_normalized.find(norm_word)
                if idx != -1:
                    mapping = self._map_reading_to_original(content, idx, norm_word)
                    if mapping:
                        matches.append((mapping[0], mapping[1], "reading"))
                        continue

        if not matches:
            return _html_escape(content[:max_len], quote=False) + (
                "..." if len(content) > max_len else ""
            )

        matches.sort(key=lambda m: m[0])

        # Center window on first match
        first_idx, first_len, _ = matches[0]
        ctx = max_len - first_len
        start = max(0, first_idx - ctx // 3)
        end = min(len(content), start + max_len)

        prefix = "..." if start > 0 else ""
        suffix = "..." if end < len(content) else ""

        # Build the escaped snippet with every highlight that fits the window.
        rel_matches = [
            (idx - start, length, cls)
            for idx, length, cls in matches
            if 0 <= idx - start and idx - start + length <= end - start
        ]
        snippet = self._mark_spans(content[start:end], rel_matches)
        return f"{prefix}{snippet}{suffix}"

    def _map_reading_to_original(
        self, content: str, norm_idx: int, normalized_query: str
    ) -> Optional[Tuple[int, int]]:
        """Map a reading match back to the original text using pykakasi word boundaries.

        *norm_idx* is the position of the match in the normalized (hiragana) content.
        The DB-stored normalized content is NFKC + pykakasi, so we apply NFKC first
        to match that pipeline, then find the corresponding original text.

        Returns (start_index, length) in original text, or None if not found.
        """
        kakasi = self._get_kakasi()
        # Match the normalization pipeline: NFKC + sanitize, then pykakasi.
        # _sanitize_for_kakasi must be applied here too, otherwise control
        # chars (e.g. \r\n) shift the positions relative to the DB-stored
        # normalized content, causing highlights to land on the wrong text.
        nfkc_content = unicodedata.normalize("NFKC", content)
        sanitized_content = self._sanitize_for_kakasi(nfkc_content)
        items = kakasi.convert(sanitized_content)

        # Walk items, tracking position in normalized (hira) output
        norm_pos = 0
        match_norm_end = norm_idx + len(normalized_query)

        # Collect the NFKC-text fragments that overlap with the match
        matched_nfkc_parts: list[str] = []
        for item in items:
            hira_len = len(item["hira"])
            n_start = norm_pos
            n_end = norm_pos + hira_len

            if n_end > norm_idx and n_start < match_norm_end:
                # This item overlaps with the match range
                if hira_len == len(item["orig"]):
                    # Same-length (hiragana/katakana text) — extract exact chars
                    local_start = max(0, norm_idx - n_start)
                    local_end = min(hira_len, match_norm_end - n_start)
                    matched_nfkc_parts.append(item["orig"][local_start:local_end])
                else:
                    # Kanji expansion — include the whole word
                    matched_nfkc_parts.append(item["orig"])

            norm_pos = n_end

        if not matched_nfkc_parts:
            return None

        # Search for the matched text in the original content
        matched_text = "".join(matched_nfkc_parts)
        idx = content.find(matched_text)
        if idx != -1:
            return (idx, len(matched_text))

        # Fallback: search in NFKC content (handles fullwidth/halfwidth differences)
        nfkc_idx = nfkc_content.find(matched_text)
        if nfkc_idx != -1 and nfkc_idx < len(content):
            # Approximate: use same position (NFKC rarely changes length for CJK)
            match_len = min(len(matched_text), len(content) - nfkc_idx)
            return (nfkc_idx, match_len)

        return None

    def _make_snippet(
        self,
        content: str,
        query: str,
        content_normalized: str = "",
        normalized_query: str = "",
        max_len: int = 80,
        *,
        is_romaji: bool = False,
    ) -> str:
        """Generate a highlighted snippet around the first match of *query* in *content*.

        Falls back to searching the normalized (hiragana) content when the exact
        query string is not found in the original text (e.g. kanji reading match).
        When *is_romaji* is True, non-exact matches use the "reading" highlight
        class (blue dashed) instead of the default yellow.
        """
        if not content:
            return ""

        # 1. Exact match in original content (always yellow)
        lower_content = content.lower()
        lower_query = query.lower()
        idx = lower_content.find(lower_query)
        if idx != -1:
            return self._build_snippet(content, idx, len(query), max_len)

        # 2. Normalized query in original content (hiragana query matching katakana text etc.)
        #    For romaji input, this is a reading match → blue "reading" class.
        if normalized_query and normalized_query != lower_query:
            idx = lower_content.find(normalized_query)
            if idx != -1:
                cls = "reading" if is_romaji else ""
                return self._build_snippet(
                    content, idx, len(normalized_query), max_len, cls
                )

        # 3. Match in normalized content (kanji reading match — e.g. 好き matched by すき)
        if content_normalized and normalized_query:
            idx = content_normalized.find(normalized_query)
            if idx != -1:
                mapping = self._map_reading_to_original(content, idx, normalized_query)
                if mapping:
                    orig_idx, orig_len = mapping
                    return self._build_snippet(
                        content, orig_idx, orig_len, max_len, "reading"
                    )

        # 4. No match found — show beginning of content
        return _html_escape(content[:max_len], quote=False) + (
            "..." if len(content) > max_len else ""
        )

    # ------------------------------------------------------------------
    # Blog snippet generation
    # ------------------------------------------------------------------

    def _make_blog_snippet(
        self,
        title: str,
        content: str,
        query: str,
        content_normalized: str = "",
        title_normalized: str = "",
        max_len: int = 80,
    ) -> str:
        """Generate a highlighted snippet for a blog search result.

        Priority:
        1. Match in content body (delegated to ``_make_snippet``)
        2. Match in title with ``<mark>`` highlighting
        3. First *max_len* chars of content as fallback

        With several words, a body (else a title) holding any of them gives a
        window of *max_len* characters around the earliest match. It marks the
        first occurrence of each word inside that window; a word further away
        is not marked.
        """
        words = query.split()
        if len(words) > 1:
            for text, normalized in (
                (content, content_normalized),
                (title, title_normalized),
            ):
                snippet = self._make_multi_word_snippet(
                    text, words, normalized, max_len=max_len
                )
                if "<mark" in snippet:
                    return snippet

        normalized_query = self._normalize_query(query)
        is_romaji = _is_romaji(query)

        # 1. Try content body match
        if content:
            snippet = self._make_snippet(
                content,
                query,
                content_normalized,
                normalized_query,
                max_len=max_len,
                is_romaji=is_romaji,
            )
            # _make_snippet escapes the text, so "<mark" appears only when it marked a match.
            if "<mark" in snippet:
                return snippet

        # 2. Try title match
        if title:
            lower_title = title.lower()
            lower_query = query.lower()
            idx = lower_title.find(lower_query)
            if idx != -1:
                return self._mark_spans(title, [(idx, len(query), "")])
            # Normalized match in title
            if normalized_query and normalized_query != lower_query:
                idx = lower_title.find(normalized_query)
                if idx != -1:
                    cls = "reading" if is_romaji else ""
                    return self._mark_spans(title, [(idx, len(normalized_query), cls)])
            # Reading match in title_normalized
            if title_normalized and normalized_query:
                idx = title_normalized.find(normalized_query)
                if idx != -1:
                    mapping = self._map_reading_to_original(
                        title, idx, normalized_query
                    )
                    if mapping:
                        orig_idx, orig_len = mapping
                        return self._mark_spans(
                            title, [(orig_idx, orig_len, "reading")]
                        )

        # 3. Fallback: first max_len chars of content
        if content:
            return _html_escape(content[:max_len], quote=False) + (
                "..." if len(content) > max_len else ""
            )
        return _html_escape(title or "", quote=False)

    # ------------------------------------------------------------------
    # Blog search (sync, runs in executor)
    # ------------------------------------------------------------------

    @staticmethod
    def _fts_word(
        word: str, literal_columns: str, all_columns: str, exact_only: bool
    ) -> str:
        """The FTS5 expression for one word, the same rule for messages and blogs.

        *exact_only* looks for the literal text in *literal_columns*. Otherwise
        the kana-folded word is looked up in *all_columns*, and a Latin word
        also as typed: folding turns "music" into kana, which English text
        never holds.
        """
        literal = f"{{{literal_columns}}}: {_fts_phrase(word.lower())}"
        if exact_only:
            return literal
        reading = (
            f"{{{all_columns}}}: {_fts_phrase(SearchService._normalize_query(word))}"
        )
        if _is_romaji(word) and len(word) >= 3:
            return f"({literal} OR {reading})"
        return reading

    def _search_blogs_sync(
        self,
        query: str,
        service: Optional[str],
        member_id: Optional[int],
        limit: int,
        offset: int,
        *,
        services: Optional[List[str]] = None,
        member_ids: Optional[List[int]] = None,
        member_filters: Optional[List[tuple]] = None,
        exact_only: bool = False,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        raw_rows_only: bool = False,
    ) -> Tuple[List[Dict[str, Any]], int]:
        """Search indexed blog content. Returns ``(results, total_count)``.

        Every word of *query* must appear in the post, in its title or its text.
        Raises :class:`SearchQueryError` when a query fails.

        When *raw_rows_only* is True, returns lightweight dicts without
        snippet computation (used by the merged "all" code path to defer
        expensive work until after pagination).
        """
        # NOTE: Must use read connection — this method runs in the read executor
        # thread via _search_sync(). Using _get_conn() (write connection) causes
        # SQLite thread-safety errors. If adding a third connection or executor,
        # refactor to pass the connection as a parameter instead.
        conn = self._get_read_conn()

        # As in message search: several words are ANDed, one is taken as typed.
        words = query.split()
        if len(words) <= 1:
            words = [query]

        # --- Filter clauses ---
        filter_clauses: list[str] = []
        filter_params: list[Any] = []

        if service:
            filter_clauses.append("b.service = ?")
            filter_params.append(service)
        if member_id is not None:
            filter_clauses.append("b.member_id = ?")
            filter_params.append(member_id)

        # Multi-service/member OR filter
        if services or member_ids or member_filters:
            or_parts: list[str] = []
            if services:
                placeholders = ",".join("?" for _ in services)
                or_parts.append(f"b.service IN ({placeholders})")
                filter_params.extend(services)
            if member_ids:
                placeholders = ",".join("?" for _ in member_ids)
                or_parts.append(f"b.member_id IN ({placeholders})")
                filter_params.extend(member_ids)
            if member_filters:
                for svc_id, mid in member_filters:
                    or_parts.append("(b.service = ? AND b.member_id = ?)")
                    filter_params.extend([svc_id, mid])
            filter_clauses.append(f"({' OR '.join(or_parts)})")

        # Date range filters (uses published_at)
        if date_from:
            filter_clauses.append("b.published_at >= ?")
            filter_params.append(date_from)
        if date_to:
            filter_clauses.append("b.published_at <= ?")
            filter_params.append(date_to)

        filter_sql = ""
        if filter_clauses:
            filter_sql = " AND " + " AND ".join(filter_clauses)

        # --- Build query ---
        all_params: list[Any] = []

        if all(len(self._normalize_query(w)) >= 3 for w in words):
            # FTS5 MATCH — every word is one escaped phrase string
            match_expr = " AND ".join(
                self._fts_word(
                    w,
                    "title content",
                    "title title_normalized content content_normalized",
                    exact_only,
                )
                for w in words
            )
            data_sql = (
                "SELECT b.blog_id, b.title, b.title_normalized, b.content, "
                "b.content_normalized, b.service, b.member_id, b.member_name, "
                "b.published_at, b.blog_url "
                "FROM search_blogs_fts f "
                "JOIN search_blogs b ON f.rowid = b.rowid "
                f"WHERE search_blogs_fts MATCH ? {filter_sql} "
                "ORDER BY b.published_at DESC"
            )
            all_params.append(match_expr)
            all_params.extend(filter_params)
        else:
            # LIKE fallback: each word must match (AND)
            like_clauses: list[str] = []
            for w in words:
                literal = _like_contains(w)
                if exact_only:
                    like_clauses.append(
                        "(b.title LIKE ? ESCAPE '\\' OR b.content LIKE ? ESCAPE '\\')"
                    )
                    all_params.extend([literal, literal])
                else:
                    reading = _like_contains(self._normalize_query(w))
                    like_clauses.append(
                        "(b.title LIKE ? ESCAPE '\\' "
                        "OR b.title_normalized LIKE ? ESCAPE '\\' "
                        "OR b.content LIKE ? ESCAPE '\\' "
                        "OR b.content_normalized LIKE ? ESCAPE '\\')"
                    )
                    all_params.extend([literal, reading, literal, reading])
            all_params.extend(filter_params)
            data_sql = (
                "SELECT b.blog_id, b.title, b.title_normalized, b.content, "
                "b.content_normalized, b.service, b.member_id, b.member_name, "
                "b.published_at, b.blog_url "
                f"FROM search_blogs b "
                f"WHERE {' AND '.join(like_clauses)} {filter_sql} "
                "ORDER BY b.published_at DESC"
            )

        # --- Count ---
        count_sql = f"SELECT COUNT(*) FROM ({data_sql})"
        [(total_count,)] = _fetch_all(conn, count_sql, list(all_params), "blog_count")

        # --- Paginated results ---
        if limit > 0:
            page_sql = f"{data_sql} LIMIT ? OFFSET ?"
            page_params = list(all_params) + [limit, offset]
        else:
            # limit=0 means fetch all (used for merged "all" queries)
            page_sql = data_sql
            page_params = list(all_params)

        rows = _fetch_all(conn, page_sql, page_params, "blog_page")

        # --- Build results ---
        results: list[Dict[str, Any]] = []
        for r in rows:
            title = r[1] or ""
            title_norm = r[2] or ""
            content = r[3] or ""
            content_norm = r[4] or ""

            # Determine match_type for ordering (exact > reading)
            lower_title, lower_content = title.lower(), content.lower()
            has_exact = all(
                w.lower() in lower_title or w.lower() in lower_content for w in words
            )
            blog_match_type = "exact" if has_exact else "reading"

            if raw_rows_only:
                # Lightweight dict — skip expensive snippet computation
                results.append(
                    {
                        "result_type": "blog",
                        "blog_id": r[0],
                        "title": title,
                        "title_normalized": title_norm,
                        "content": content,
                        "content_normalized": content_norm,
                        "service": r[5],
                        "member_id": r[6],
                        "member_name": r[7],
                        "published_at": r[8],
                        "blog_url": r[9],
                        "match_type": blog_match_type,
                    }
                )
            else:
                snippet = self._make_blog_snippet(
                    title,
                    content,
                    query,
                    content_normalized=content_norm,
                    title_normalized=title_norm,
                )

                results.append(
                    {
                        "result_type": "blog",
                        "blog_id": r[0],
                        "title": title,
                        "snippet": snippet,
                        "service": r[5],
                        "member_id": r[6],
                        "member_name": r[7],
                        "published_at": r[8],
                        "blog_url": r[9],
                        "match_type": blog_match_type,
                    }
                )

        return results, total_count

    # ------------------------------------------------------------------
    # Message result helpers
    # ------------------------------------------------------------------

    def _build_message_result_dict(
        self,
        row: tuple,
        query_info: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Build a single message result dict with snippet and match_type.

        *row* is a DB row with columns:
            (message_id, content, content_normalized, service, group_id,
             group_name, member_id, member_name, timestamp, type, match_type)

        *query_info* bundles the pre-computed search query metadata:
            first_term, first_norm, query_is_romaji, is_multi_word, words,
            exact_only.
        """
        content = row[1] or ""
        content_norm = row[2] or ""
        lower_content = content.lower()

        first_term = query_info["first_term"]
        first_norm = query_info["first_norm"]
        query_is_romaji = query_info["query_is_romaji"]
        is_multi_word = query_info["is_multi_word"]
        words = query_info["words"]
        exact_only = query_info["exact_only"]

        if exact_only:
            if is_multi_word:
                snippet = self._make_multi_word_snippet(content, words, content_norm)
            else:
                snippet = self._make_snippet(
                    content,
                    first_term,
                    content_norm,
                    first_norm,
                    is_romaji=query_is_romaji,
                )
            match_type = "exact"
        elif is_multi_word:
            snippet = self._make_multi_word_snippet(content, words, content_norm)
            all_exact = all(w.lower() in lower_content for w in words)
            match_type = "exact" if all_exact else "reading"
        else:
            snippet = self._make_snippet(
                content,
                first_term,
                content_norm,
                first_norm,
                is_romaji=query_is_romaji,
            )
            has_exact = first_term.lower() in lower_content
            match_type = "exact" if has_exact else "reading"

        return {
            "result_type": "message",
            "message_id": row[0],
            "content": content,
            "snippet": snippet,
            "service": row[3],
            "group_id": row[4],
            "group_name": row[5],
            "member_id": row[6],
            "member_name": row[7],
            "timestamp": row[8],
            "type": row[9] if len(row) > 9 and row[9] else "text",
            "match_type": match_type,
        }

    @staticmethod
    def _tag_is_group_chat(
        results: List[Dict[str, Any]],
        conn: sqlite3.Connection,
    ) -> None:
        """Add ``is_group_chat`` flag to message results in-place.

        Queries the index for the distinct member count per
        (service, group_id) and marks results from multi-member groups.
        Only message results (those with a ``group_id`` key) are tagged.
        """
        group_ids = list({r["group_id"] for r in results if "group_id" in r})
        if not group_ids:
            return
        placeholders = ",".join("?" for _ in group_ids)
        gc_rows = conn.execute(
            f"SELECT service, group_id, COUNT(DISTINCT member_id) "
            f"FROM search_messages "
            f"WHERE group_id IN ({placeholders}) "
            f"GROUP BY service, group_id",
            group_ids,
        ).fetchall()
        group_chat_set = {(svc, gid) for svc, gid, cnt in gc_rows if cnt > 1}
        for r in results:
            if "group_id" in r:
                r["is_group_chat"] = (r["service"], r["group_id"]) in group_chat_set

    # ------------------------------------------------------------------
    # Search (sync, runs in executor)
    # ------------------------------------------------------------------

    def _search_sync(
        self,
        query: str,
        service: Optional[str],
        group_id: Optional[int],
        member_id: Optional[int],
        limit: int,
        offset: int,
        *,
        services: Optional[List[str]] = None,
        member_ids: Optional[List[int]] = None,
        member_filters: Optional[List[tuple]] = None,
        exact_only: bool = False,
        exclude_unread: bool = False,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        content_type: str = "all",
        conn: Optional[sqlite3.Connection] = None,
    ) -> Dict[str, Any]:
        """One page of results; raises :class:`SearchQueryError` when a query fails.

        An "all" search fails as a whole when either half does: half an answer
        would read as "nothing found" for the other half.
        """
        conn = conn or self._get_conn()

        # --- Blog-only short circuit ---
        if content_type == "blogs":
            blog_results, blog_total = self._search_blogs_sync(
                query,
                service,
                member_id,
                limit,
                offset,
                services=services,
                member_ids=member_ids,
                member_filters=member_filters,
                exact_only=exact_only,
                date_from=date_from,
                date_to=date_to,
            )
            first_norm = self._normalize_query(query)
            return {
                "query": query,
                "normalized_query": first_norm,
                "total_count": blog_total,
                "results": blog_results,
                "has_more": (offset + limit) < blog_total,
            }

        words = query.strip().split()
        is_multi_word = len(words) > 1

        # --- Alias / nickname resolution (single-word only) ---
        if not is_multi_word:
            terms = self._expand_query(query)
            nickname_info = self._resolve_nickname(query)
        else:
            terms = words
            nickname_info = None

        extra_member_name: Optional[str] = None
        if nickname_info:
            extra_member_name = nickname_info.get("member_name")
            if nickname_info.get("service") and service is None:
                service = nickname_info["service"]
            if nickname_info.get("group_id") and group_id is None:
                group_id = nickname_info["group_id"]
            if nickname_info.get("member_id") and member_id is None:
                member_id = nickname_info["member_id"]

        normalized_terms = [self._normalize_query(t) for t in terms]

        # --- Filter clauses ---
        filter_clauses: list[str] = []
        filter_params: list[Any] = []

        # Single service filter (from nickname resolution or legacy single-service param)
        if service:
            filter_clauses.append("m.service = ?")
            filter_params.append(service)
        if group_id is not None:
            filter_clauses.append("m.group_id = ?")
            filter_params.append(group_id)
        if member_id is not None:
            filter_clauses.append("m.member_id = ?")
            filter_params.append(member_id)
        if extra_member_name and member_id is None:
            filter_clauses.append("m.member_name = ?")
            filter_params.append(extra_member_name)

        # Multi-service/member OR filter (from search filter UI chips)
        # These are combined with OR: any matching service OR any matching member
        if services or member_ids or member_filters:
            or_parts: list[str] = []
            if services:
                placeholders = ",".join("?" for _ in services)
                or_parts.append(f"m.service IN ({placeholders})")
                filter_params.extend(services)
            if member_ids:
                placeholders = ",".join("?" for _ in member_ids)
                or_parts.append(f"m.member_id IN ({placeholders})")
                filter_params.extend(member_ids)
            # Service-scoped member pairs: matches all groups for that member within the service
            if member_filters:
                for svc_id, mid in member_filters:
                    or_parts.append("(m.service = ? AND m.member_id = ?)")
                    filter_params.extend([svc_id, mid])
            filter_clauses.append(f"({' OR '.join(or_parts)})")

        # Date range filters
        if date_from:
            filter_clauses.append("m.timestamp >= ?")
            filter_params.append(date_from)
        if date_to:
            filter_clauses.append("m.timestamp <= ?")
            filter_params.append(date_to)

        # Unread filter: exclude messages not yet read
        # Uses read_states table to determine read boundary per conversation.
        # JOIN on (service, group_id) only — not member_id — because:
        #   - Individual chats: one read_states row per (service, group_id, member_id)
        #   - Group chats: one read_states row with member_id=0, but search_messages
        #     stores the actual author's member_id per message
        # MAX(last_read_id) handles both cases correctly.
        # Also includes individually revealed messages (revealed_ids in read_states).
        unread_join_sql = ""
        if exclude_unread:
            unread_join_sql = (
                " LEFT JOIN ("
                "SELECT service, group_id, MAX(last_read_id) as last_read_id "
                "FROM read_states GROUP BY service, group_id"
                ") rs ON m.service = rs.service AND m.group_id = rs.group_id"
            )
            # Collect revealed_ids so they bypass the last_read_id boundary.
            # SD-BE-SVC-12: revealed message ids are only unique per
            # (service, group_id) — a bare `m.message_id IN (...)` would leak a
            # reveal across services/groups and un-hide a colliding id elsewhere.
            # Scope each reveal set by its (service, group_id).
            revealed_by_scope: Dict[Tuple[str, int], set[int]] = {}
            rs_rows = _fetch_all(
                conn,
                "SELECT service, group_id, revealed_ids FROM read_states "
                "WHERE revealed_ids != '[]'",
                [],
                "revealed_ids",
            )
            for svc_id, gid, rids_json in rs_rows:
                try:
                    ids = json.loads(rids_json)
                except Exception:
                    continue
                if ids:
                    revealed_by_scope.setdefault((svc_id, gid), set()).update(ids)
            if revealed_by_scope:
                reveal_parts: list[str] = []
                for (svc_id, gid), ids in revealed_by_scope.items():
                    placeholders = ",".join("?" for _ in ids)
                    reveal_parts.append(
                        f"(m.service = ? AND m.group_id = ? "
                        f"AND m.message_id IN ({placeholders}))"
                    )
                    filter_params.append(svc_id)
                    filter_params.append(gid)
                    filter_params.extend(list(ids))
                revealed_sql = f" OR {' OR '.join(reveal_parts)}"
            else:
                revealed_sql = ""
            # A room without a row counts as read, except when rows were lost
            # with a damaged file: then nothing says that it was read.
            lost = _fetch_all(
                conn,
                "SELECT 1 FROM search_meta WHERE key = ?",
                [_STATES_LOST_KEY],
                "read_states_lost",
            )
            no_row_sql = "" if lost else "rs.last_read_id IS NULL OR "
            filter_clauses.append(
                f"({no_row_sql}m.message_id <= rs.last_read_id{revealed_sql})"
            )

        filter_sql = ""
        if filter_clauses:
            filter_sql = " AND " + " AND ".join(filter_clauses)

        # --- Build query ---
        all_params: list[Any] = []

        if is_multi_word:
            # Multi-word: all words must appear in the same message (AND logic)
            # Use normalized length for FTS5 check — romaji "suki" normalizes to "すき" (2 chars)
            use_fts = all(len(self._normalize_query(w)) >= 3 for w in words)
            if use_fts:
                match_expr = " AND ".join(
                    self._fts_word(
                        w, "content", "content content_normalized", exact_only
                    )
                    for w in words
                )
                data_sql = (
                    "SELECT m.message_id, m.content, m.content_normalized, "
                    "m.service, m.group_id, m.group_name, m.member_id, m.member_name, "
                    "m.timestamp, m.type, 0 as match_type "
                    "FROM search_fts f "
                    "JOIN search_messages m ON f.rowid = m.rowid "
                    f"{unread_join_sql} "
                    f"WHERE search_fts MATCH ? {filter_sql} "
                    "ORDER BY m.timestamp DESC"
                )
                all_params.append(match_expr)
                all_params.extend(filter_params)
            else:
                # LIKE fallback: each word must match (AND)
                like_clauses: list[str] = []
                for w in words:
                    norm_w = self._normalize_query(w)
                    if exact_only:
                        like_clauses.append("m.content LIKE ? ESCAPE '\\'")
                        all_params.append(_like_contains(w))
                    else:
                        like_clauses.append(
                            "(m.content LIKE ? ESCAPE '\\' "
                            "OR m.content_normalized LIKE ? ESCAPE '\\')"
                        )
                        all_params.extend([_like_contains(w), _like_contains(norm_w)])
                all_params.extend(filter_params)
                data_sql = (
                    "SELECT m.message_id, m.content, m.content_normalized, "
                    "m.service, m.group_id, m.group_name, m.member_id, m.member_name, "
                    "m.timestamp, m.type, 0 as match_type "
                    f"FROM search_messages m {unread_join_sql} "
                    f"WHERE {' AND '.join(like_clauses)} {filter_sql} "
                    "ORDER BY m.timestamp DESC"
                )
        else:
            # Single-word: existing logic with UNION for alias-expanded terms
            sub_queries: list[str] = []
            for i, term in enumerate(terms):
                norm = normalized_terms[i]
                is_term_romaji = _is_romaji(term)

                if len(norm) >= 3:
                    if exact_only:
                        # Exact match only -- literal substring match in original
                        # text, NOT Levenshtein fuzzy search. Skips
                        # pronunciation/reading-based matching via
                        # pykakasi-normalized kana column.
                        match_expr = f"{{content}}: {_fts_phrase(term.lower())}"
                    else:
                        # Reading match (match_type=1) when romaji, exact (0) otherwise
                        mt = 1 if is_term_romaji else 0
                        match_expr = (
                            f"{{content content_normalized}}: {_fts_phrase(norm)}"
                        )

                    sq_mt = 0 if exact_only else (1 if is_term_romaji else 0)
                    sq = (
                        "SELECT m.message_id, m.content, m.content_normalized, "
                        "m.service, m.group_id, m.group_name, m.member_id, m.member_name, "
                        f"m.timestamp, m.type, {sq_mt} as match_type "
                        "FROM search_fts f "
                        f"JOIN search_messages m ON f.rowid = m.rowid {unread_join_sql} "
                        f"WHERE search_fts MATCH ? {filter_sql}"
                    )
                    all_params.append(match_expr)
                    all_params.extend(filter_params)
                    sub_queries.append(sq)

                    # Romaji: also search English text (skip in exact_only mode -- already covered above)
                    if not exact_only and is_term_romaji and len(term) >= 3:
                        en_match = f"{{content}}: {_fts_phrase(term.lower())}"
                        sq_en = (
                            "SELECT m.message_id, m.content, m.content_normalized, "
                            "m.service, m.group_id, m.group_name, m.member_id, m.member_name, "
                            "m.timestamp, m.type, 0 as match_type "
                            "FROM search_fts f "
                            f"JOIN search_messages m ON f.rowid = m.rowid {unread_join_sql} "
                            f"WHERE search_fts MATCH ? {filter_sql}"
                        )
                        all_params.append(en_match)
                        all_params.extend(filter_params)
                        sub_queries.append(sq_en)
                else:
                    if exact_only:
                        sq = (
                            "SELECT m.message_id, m.content, m.content_normalized, "
                            "m.service, m.group_id, m.group_name, m.member_id, m.member_name, "
                            "m.timestamp, m.type, 0 as match_type "
                            f"FROM search_messages m {unread_join_sql} "
                            f"WHERE m.content LIKE ? ESCAPE '\\' {filter_sql}"
                        )
                        all_params.append(_like_contains(term))
                    else:
                        sq = (
                            "SELECT m.message_id, m.content, m.content_normalized, "
                            "m.service, m.group_id, m.group_name, m.member_id, m.member_name, "
                            "m.timestamp, m.type, 0 as match_type "
                            f"FROM search_messages m {unread_join_sql} "
                            "WHERE (m.content LIKE ? ESCAPE '\\' "
                            f"OR m.content_normalized LIKE ? ESCAPE '\\') {filter_sql}"
                        )
                        all_params.append(_like_contains(term))
                        all_params.append(_like_contains(norm))
                    all_params.extend(filter_params)
                    sub_queries.append(sq)

            if not sub_queries:
                if content_type == "all":
                    # No message results, but still search blogs
                    blog_results, blog_total = self._search_blogs_sync(
                        query,
                        service,
                        member_id,
                        limit,
                        offset,
                        services=services,
                        member_ids=member_ids,
                        member_filters=member_filters,
                        exact_only=exact_only,
                        date_from=date_from,
                        date_to=date_to,
                    )
                    first_norm = self._normalize_query(query)
                    return {
                        "query": query,
                        "normalized_query": first_norm,
                        "total_count": blog_total,
                        "results": blog_results,
                        "has_more": (offset + limit) < blog_total,
                    }
                return {
                    "query": query,
                    "normalized_query": "",
                    "total_count": 0,
                    "results": [],
                    "has_more": False,
                }

            union_sql = " UNION ALL ".join(sub_queries)
            # SD-BE-SVC-03: message_id is only unique per (message_id, service)
            # (schema: UNIQUE(message_id, service)).  Dedupe by message_id alone
            # would collapse two different messages that share an id across
            # services into one row, silently dropping one service's match and
            # miscounting.  Group by (message_id, service) to keep both.
            data_sql = (
                f"SELECT message_id, content, content_normalized, service, group_id, group_name, "
                f"member_id, member_name, timestamp, type, MIN(match_type) as match_type "
                f"FROM ({union_sql}) "
                f"GROUP BY message_id, service "
                f"ORDER BY match_type, timestamp DESC"
            )

        # --- Execute with count + pagination ---
        count_sql = f"SELECT COUNT(*) FROM ({data_sql})"
        [(total_count,)] = _fetch_all(
            conn, count_sql, list(all_params), "message_count"
        )

        page_sql = f"{data_sql} LIMIT ? OFFSET ?"
        page_params = list(all_params) + [limit, offset]

        rows = _fetch_all(conn, page_sql, page_params, "message_page")

        # --- Build results ---
        first_term = words[0] if is_multi_word else query
        first_norm = self._normalize_query(first_term)
        query_is_romaji = _is_romaji(first_term)
        query_info: Dict[str, Any] = {
            "first_term": first_term,
            "first_norm": first_norm,
            "query_is_romaji": query_is_romaji,
            "is_multi_word": is_multi_word,
            "words": words,
            "exact_only": exact_only,
        }
        results: list[Dict[str, Any]] = [
            self._build_message_result_dict(r, query_info) for r in rows
        ]

        # Sort results: exact matches first.  Stable sort preserves the
        # original SQL timestamp-DESC ordering within each group.
        results.sort(key=lambda x: 0 if x["match_type"] == "exact" else 1)

        # revealed_ids are now handled in SQL via the unread filter clause
        # (OR m.message_id IN (...)) so no post-processing needed.

        # Tag results with is_group_chat based on distinct member count per
        # (service, group_id).  group_id is NOT unique across services, so we
        # must include service in the grouping to avoid false positives.
        if results:
            self._tag_is_group_chat(results, conn)

        # --- Merge blog results for "all" content_type ---
        if content_type == "all":
            # Deferred-snippet merge: fetch lightweight rows first, sort,
            # paginate, then compute expensive snippets only for the page.

            # 1. Fetch ALL lightweight blog rows (no snippet computation)
            raw_blog_results, blog_total = self._search_blogs_sync(
                query,
                service,
                member_id,
                limit=0,
                offset=0,
                services=services,
                member_ids=member_ids,
                member_filters=member_filters,
                exact_only=exact_only,
                date_from=date_from,
                date_to=date_to,
                raw_rows_only=True,
            )

            # 2. Fetch ALL lightweight message rows (raw DB tuples)
            all_msg_rows = _fetch_all(conn, data_sql, list(all_params), "message_all")

            # 3. Build unified lightweight sort list:
            #    (match_type_int, sort_timestamp, source_type, raw_data)
            #    raw_data is a DB row tuple for messages, a raw dict for blogs
            combined_lightweight: list[Tuple[int, str, str, Any]] = []
            for r in all_msg_rows:
                ts = r[8] or ""  # timestamp column
                # Compute match_type from content (SQL column is unreliable —
                # some sub-queries assign 0 for both exact and reading matches).
                content = r[1] or ""
                lower_content = content.lower()
                if exact_only:
                    mt = 0
                elif is_multi_word:
                    mt = 0 if all(w.lower() in lower_content for w in words) else 1
                else:
                    mt = 0 if first_term.lower() in lower_content else 1
                combined_lightweight.append((mt, ts, "message", r))
            for b in raw_blog_results:
                ts = b.get("published_at", "") or ""
                mt = 0 if b.get("match_type") == "exact" else 1
                combined_lightweight.append((mt, ts, "blog", b))

            # 4. Sort: match_type ASC (exact=0 first), then timestamp DESC
            #    Use Python's stable sort: sort by secondary key first,
            #    then primary key.
            combined_lightweight.sort(
                key=lambda x: x[1], reverse=True
            )  # timestamp DESC
            combined_lightweight.sort(key=lambda x: x[0])  # match_type ASC (stable)

            combined_total = len(combined_lightweight)

            # 5. Paginate (slice)
            if limit > 0:
                page_items = combined_lightweight[offset : offset + limit]
            else:
                page_items = combined_lightweight

            # 6. Build full result dicts with snippets ONLY for the page
            paginated: list[Dict[str, Any]] = []
            for _mt, _ts, source_type, raw_data in page_items:
                if source_type == "message":
                    paginated.append(
                        self._build_message_result_dict(raw_data, query_info)
                    )
                else:
                    # raw_data is a lightweight blog dict — compute snippet now
                    blog_item = raw_data
                    snippet = self._make_blog_snippet(
                        blog_item["title"],
                        blog_item.get("content", ""),
                        query,
                        content_normalized=blog_item.get("content_normalized", ""),
                        title_normalized=blog_item.get("title_normalized", ""),
                    )
                    paginated.append(
                        {
                            "result_type": "blog",
                            "blog_id": blog_item["blog_id"],
                            "title": blog_item["title"],
                            "snippet": snippet,
                            "service": blog_item["service"],
                            "member_id": blog_item["member_id"],
                            "member_name": blog_item["member_name"],
                            "published_at": blog_item["published_at"],
                            "blog_url": blog_item["blog_url"],
                            "match_type": blog_item.get("match_type", "reading"),
                        }
                    )

            # Tag message results with is_group_chat
            msg_results = [r for r in paginated if r.get("result_type") == "message"]
            if msg_results:
                self._tag_is_group_chat(msg_results, conn)

            return {
                "query": query,
                "normalized_query": first_norm,
                "total_count": combined_total,
                "results": paginated,
                "has_more": (offset + (limit if limit > 0 else combined_total))
                < combined_total,
            }

        # --- Messages-only return (content_type == "messages") ---
        return {
            "query": query,
            "normalized_query": first_norm,
            "total_count": total_count,
            "results": results,
            "has_more": (offset + limit) < total_count,
        }

    # ------------------------------------------------------------------
    # Service resolution
    # ------------------------------------------------------------------

    def _resolve_service_id(self, display_name: str) -> Optional[str]:
        """Map service display name to service identifier."""
        try:
            return get_service_identifier(display_name)
        except Exception:
            return None

    # ------------------------------------------------------------------
    # Index building (sync, runs in executor)
    # ------------------------------------------------------------------

    # How often to release the GIL during CPU-bound normalization loops
    # (every N items, call time.sleep(0) to let the event loop run).
    _GIL_YIELD_INTERVAL = 50

    def _build_full_index_sync(self) -> int:
        self._building = True
        count = 0
        hidden_skipped = 0  # withdrawn messages are never indexed
        try:
            output_dir = get_output_dir()
            if not output_dir.exists():
                logger.warning(
                    "Output directory does not exist, skipping index build",
                    path=str(output_dir),
                )
                return 0

            conn = self._get_conn()
            # Full rebuild-over-existing: clear stale rows so INSERT OR REPLACE
            # cannot leave orphaned FTS entries (belt-and-suspenders alongside
            # recursive_triggers=ON, which fires the delete triggers on replace).
            conn.execute("DELETE FROM search_messages")
            conn.execute("DELETE FROM search_blogs")
            conn.commit()
            batch: list[Tuple[Any, ...]] = []
            normalize_count = 0

            for service_dir in output_dir.iterdir():
                if not service_dir.is_dir():
                    continue

                service_id = get_service_identifier(service_dir.name)
                if service_id is None:
                    continue

                messages_dir = service_dir / "messages"
                if not messages_dir.exists():
                    continue

                for group_dir in messages_dir.iterdir():
                    if not group_dir.is_dir():
                        continue

                    parts = group_dir.name.split(" ", 1)
                    if len(parts) != 2:
                        continue
                    try:
                        gid = int(parts[0])
                    except ValueError:
                        continue
                    g_name = parts[1]

                    for member_dir in group_dir.iterdir():
                        if not member_dir.is_dir():
                            continue

                        m_parts = member_dir.name.split(" ", 1)
                        if len(m_parts) != 2:
                            continue
                        try:
                            mid = int(m_parts[0])
                        except ValueError:
                            continue
                        m_name = m_parts[1]

                        msg_file = member_dir / "messages.json"
                        if not msg_file.exists():
                            continue

                        try:
                            with open(msg_file, "r", encoding="utf-8") as f:
                                data = json.load(f)
                        except Exception as e:
                            logger.warning(
                                "Failed to read messages file for indexing",
                                path=str(msg_file),
                                error=str(e),
                            )
                            continue

                        for msg in data.get("messages", []):
                            if is_hidden_message(msg):
                                hidden_skipped += 1
                                continue
                            content = msg.get("content")
                            if content is None:
                                continue
                            try:
                                normalized = self._normalize_with_readings(content)
                            except Exception as e:
                                logger.warning(
                                    "pykakasi normalization failed, storing raw content",
                                    error=str(e),
                                )
                                normalized = content
                            normalize_count += 1
                            if normalize_count % self._GIL_YIELD_INTERVAL == 0:
                                time.sleep(0)
                            batch.append(
                                (
                                    msg.get("id"),
                                    service_id,
                                    gid,
                                    g_name,
                                    mid,
                                    m_name,
                                    msg.get("timestamp"),
                                    content,
                                    normalized,
                                    msg.get("type", "text"),
                                )
                            )
                            if len(batch) >= _BATCH_SIZE:
                                conn.executemany(
                                    "INSERT OR REPLACE INTO search_messages "
                                    "(message_id, service, group_id, group_name, member_id, member_name, "
                                    "timestamp, content, content_normalized, type) "
                                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                                    batch,
                                )
                                conn.commit()
                                count += len(batch)
                                batch.clear()
                                # Release the GIL so the event loop can serve
                                # API requests while the index build continues.
                                time.sleep(0)

            if batch:
                conn.executemany(
                    "INSERT OR REPLACE INTO search_messages "
                    "(message_id, service, group_id, group_name, member_id, member_name, "
                    "timestamp, content, content_normalized, type) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    batch,
                )
                conn.commit()
                count += len(batch)
                batch.clear()

            blog_count = self._build_blog_index_sync()

            now = datetime.now(timezone.utc).isoformat()
            conn.execute(
                "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
                ("last_full_build", now),
            )
            conn.execute(
                "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
                ("index_message_count", str(count)),
            )
            conn.execute(
                "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
                ("index_blog_count", str(blog_count)),
            )
            conn.commit()
            logger.info(
                "Full search index built",
                count=count,
                blog_count=blog_count,
                hidden_skipped=hidden_skipped,
            )
        finally:
            self._building = False
        return count

    def _build_blog_index_sync(self) -> int:
        """Index blog content from output/{service_display}/blogs/ directories."""
        output_dir = get_output_dir()
        if not output_dir.exists():
            return 0

        conn = self._get_conn()
        refused = 0
        count = 0
        batch: list[Tuple[Any, ...]] = []
        normalize_count = 0

        for service_dir in output_dir.iterdir():
            if not service_dir.is_dir():
                continue

            service_id = self._resolve_service_id(service_dir.name)
            if service_id is None:
                continue

            blogs_dir = service_dir / "blogs"
            if not blogs_dir.exists():
                continue

            index_file = blogs_dir / "index.json"
            if not index_file.exists():
                continue

            try:
                with open(index_file, "r", encoding="utf-8") as f:
                    index_data = json.load(f)
            except Exception as e:
                logger.warning(
                    "Failed to read blog index.json",
                    path=str(index_file),
                    error=str(e),
                )
                continue

            members = index_data.get("members", {})
            for member_id_str, member_info in members.items():
                if member_info.get("blogs_removed", False):
                    continue

                try:
                    member_id = int(member_id_str)
                except ValueError:
                    continue

                member_name = member_info.get("name", "")
                blog_entries = member_info.get("blogs", [])

                for entry in blog_entries:
                    blog_id = entry.get("id")
                    if blog_id is None:
                        continue

                    published_at = entry.get("published_at", "")
                    # Derive date prefix from published_at for directory lookup
                    # Format: YYYYMMDD from ISO timestamp like "2026-01-17T22:21:00+09:00"
                    date_prefix = blog_date(published_at)

                    blog_dir = blog_folder_or_none(
                        blogs_dir, member_name, str(blog_id), date_prefix
                    )
                    if blog_dir is None:
                        refused += 1
                        continue
                    blog_json_path = blog_dir / "blog.json"

                    if not blog_json_path.exists():
                        continue

                    try:
                        with open(blog_json_path, "r", encoding="utf-8") as f:
                            blog_data = json.load(f)
                    except Exception as e:
                        logger.warning(
                            "Failed to read blog.json",
                            path=str(blog_json_path),
                            error=str(e),
                        )
                        continue

                    meta = blog_data.get("meta", {})
                    content_obj = blog_data.get("content", {})
                    html_content = content_obj.get("html", "")

                    title = meta.get("title", entry.get("title", ""))
                    blog_url = meta.get("url", entry.get("url", ""))

                    # Strip HTML and normalize
                    plain_content = _strip_html(html_content)
                    content_normalized = self._normalize_with_readings(plain_content)
                    title_normalized = (
                        self._normalize_with_readings(title) if title else ""
                    )
                    normalize_count += 1
                    if normalize_count % self._GIL_YIELD_INTERVAL == 0:
                        time.sleep(0)

                    batch.append(
                        (
                            str(blog_id),
                            service_id,
                            member_id,
                            member_name,
                            title,
                            title_normalized,
                            published_at,
                            blog_url,
                            plain_content,
                            content_normalized,
                        )
                    )

                    if len(batch) >= _BATCH_SIZE:
                        conn.executemany(
                            "INSERT OR REPLACE INTO search_blogs "
                            "(blog_id, service, member_id, member_name, title, title_normalized, "
                            "published_at, blog_url, content, content_normalized) "
                            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                            batch,
                        )
                        conn.commit()
                        count += len(batch)
                        batch.clear()
                        time.sleep(0)

        if refused:
            logger.warning("search_blog_path_refused", count=refused)

        if batch:
            conn.executemany(
                "INSERT OR REPLACE INTO search_blogs "
                "(blog_id, service, member_id, member_name, title, title_normalized, "
                "published_at, blog_url, content, content_normalized) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                batch,
            )
            conn.commit()
            count += len(batch)
            batch.clear()

        logger.info("Blog index built", blog_count=count)
        return count

    def _index_members_sync(
        self, members: List[Tuple[Dict, Dict]], service: str
    ) -> int:
        """Incrementally index only NEW messages for members that changed.

        Queries the max indexed message_id per member and only processes
        messages with a higher ID, avoiding redundant pykakasi calls.
        """
        conn = self._get_conn()
        output_dir = get_output_dir()
        if not output_dir.exists():
            return 0

        service_display = get_service_display_name(service)
        count = 0
        hidden_skipped = 0  # withdrawn messages are never indexed
        batch: list[Tuple[Any, ...]] = []

        # Batch query: get max indexed message_id for all members at once
        max_indexed_ids: dict[tuple, int] = {}
        for row in conn.execute(
            "SELECT group_id, member_id, MAX(message_id) FROM search_messages "
            "WHERE service = ? GROUP BY group_id, member_id",
            (service,),
        ):
            max_indexed_ids[(row[0], row[1])] = row[2]

        for group_dict, member_dict in members:
            gid = group_dict.get("id")
            g_name = group_dict.get("name", "")
            mid = member_dict.get("id")
            m_name = member_dict.get("name", "")

            max_indexed_id = max_indexed_ids.get((gid, mid), 0)

            group_dir_name = f"{gid} {g_name}"
            member_dir_name = f"{mid} {m_name}"
            msg_file = (
                output_dir
                / service_display
                / "messages"
                / group_dir_name
                / member_dir_name
                / "messages.json"
            )

            if not msg_file.exists():
                continue

            try:
                with open(msg_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
            except Exception as e:
                logger.warning(
                    "Failed to read messages for incremental index",
                    path=str(msg_file),
                    error=str(e),
                )
                continue

            for msg in data.get("messages", []):
                if is_hidden_message(msg):
                    hidden_skipped += 1
                    continue
                msg_id = msg.get("id")
                if msg_id is None:
                    continue
                # Skip messages already indexed
                if msg_id <= max_indexed_id:
                    continue
                content = msg.get("content")
                if content is None:
                    continue
                try:
                    normalized = self._normalize_with_readings(content)
                except Exception as e:
                    logger.warning(
                        "pykakasi normalization failed, storing raw content",
                        error=str(e),
                    )
                    normalized = content
                batch.append(
                    (
                        msg_id,
                        service,
                        gid,
                        g_name,
                        mid,
                        m_name,
                        msg.get("timestamp"),
                        content,
                        normalized,
                        msg.get("type", "text"),
                    )
                )
                if len(batch) >= _BATCH_SIZE:
                    conn.executemany(
                        "INSERT OR REPLACE INTO search_messages "
                        "(message_id, service, group_id, group_name, member_id, member_name, "
                        "timestamp, content, content_normalized, type) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        batch,
                    )
                    conn.commit()
                    count += len(batch)
                    batch.clear()
                    time.sleep(0)

        if batch:
            conn.executemany(
                "INSERT OR REPLACE INTO search_messages "
                "(message_id, service, group_id, group_name, member_id, member_name, "
                "timestamp, content, content_normalized, type) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                batch,
            )
            conn.commit()
            count += len(batch)

        # Record timestamp for debugging — helps trace when each service
        # was last incrementally indexed and how many messages were added.
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)",
            ("last_incremental_index", f"{now} service={service} new={count}"),
        )
        conn.commit()

        logger.info(
            "Incremental index update",
            service=service,
            new_messages=count,
            hidden_skipped=hidden_skipped,
        )
        return count

    def _index_blogs_for_service_sync(self, service: str) -> int:
        """Incrementally index new cached blogs for a single service.

        Only processes blogs not already present in the index, avoiding
        expensive pykakasi normalization of already-indexed content.
        """
        conn = self._get_conn()
        output_dir = get_output_dir()
        if not output_dir.exists():
            return 0

        # Find the service display directory
        service_dir = None
        for d in output_dir.iterdir():
            if d.is_dir() and self._resolve_service_id(d.name) == service:
                service_dir = d
                break
        if not service_dir:
            return 0

        blogs_dir = service_dir / "blogs"
        if not blogs_dir.is_dir():
            return 0

        index_path = blogs_dir / "index.json"
        if not index_path.exists():
            return 0
        try:
            with open(index_path, "r", encoding="utf-8") as f:
                index_data = json.load(f)
        except Exception:
            return 0

        # Get already-indexed blog IDs for this service to skip them
        existing_ids: set[str] = set()
        for row in conn.execute(
            "SELECT blog_id FROM search_blogs WHERE service = ?", (service,)
        ):
            existing_ids.add(row[0])

        refused = 0
        total = 0
        batch: list[Tuple[Any, ...]] = []
        normalize_count = 0
        members = index_data.get("members", {})

        for member_id_str, member_info in members.items():
            if member_info.get("blogs_removed", False):
                continue
            try:
                member_id = int(member_id_str)
            except ValueError:
                continue

            member_name = member_info.get("name", "")
            member_dir = member_folder_or_none(blogs_dir, member_name)
            if member_dir is None:
                refused += 1
                continue
            if not member_dir.is_dir():
                continue

            for entry in member_info.get("blogs", []):
                blog_id = entry.get("id")
                if blog_id is None:
                    continue

                # Skip already-indexed blogs
                if str(blog_id) in existing_ids:
                    continue

                published_at = entry.get("published_at", "")
                date_prefix = blog_date(published_at)

                blog_dir = blog_folder_or_none(
                    blogs_dir, member_name, str(blog_id), date_prefix
                )
                if blog_dir is None:
                    refused += 1
                    continue
                blog_json_path = blog_dir / "blog.json"
                if not blog_json_path.exists():
                    continue

                try:
                    with open(blog_json_path, "r", encoding="utf-8") as f:
                        blog_data = json.load(f)
                except Exception:
                    continue

                html_content = blog_data.get("content", {}).get("html", "")
                if not html_content:
                    continue

                meta = blog_data.get("meta", {})
                title = meta.get("title", entry.get("title", ""))
                blog_url = meta.get("url", entry.get("url", ""))
                plain_content = _strip_html(html_content)
                content_normalized = self._normalize_with_readings(plain_content)
                title_normalized = self._normalize_with_readings(title) if title else ""
                normalize_count += 1
                if normalize_count % self._GIL_YIELD_INTERVAL == 0:
                    time.sleep(0)

                batch.append(
                    (
                        str(blog_id),
                        service,
                        member_id,
                        member_name,
                        title,
                        title_normalized,
                        published_at,
                        blog_url,
                        plain_content,
                        content_normalized,
                    )
                )
                if len(batch) >= _BATCH_SIZE:
                    conn.executemany(
                        "INSERT OR REPLACE INTO search_blogs "
                        "(blog_id, service, member_id, member_name, title, title_normalized, "
                        "published_at, blog_url, content, content_normalized) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        batch,
                    )
                    conn.commit()
                    total += len(batch)
                    batch.clear()
                    time.sleep(0)

        if refused:
            logger.warning("search_blog_path_refused", count=refused)

        if batch:
            conn.executemany(
                "INSERT OR REPLACE INTO search_blogs "
                "(blog_id, service, member_id, member_name, title, title_normalized, "
                "published_at, blog_url, content, content_normalized) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                batch,
            )
            conn.commit()
            total += len(batch)

        logger.info("Blog index updated for service", service=service, new_blogs=total)
        return total

    def _get_status_sync(self) -> Dict[str, Any]:
        """Index counts and whether a build runs.

        An index that cannot be read counts as empty (logged), so the dialog
        still learns that a build has ended.
        """
        indexed_count = blog_indexed_count = 0
        last_build = None
        try:
            conn = self._get_read_conn()
            row = conn.execute("SELECT COUNT(*) FROM search_messages").fetchone()
            indexed_count = row[0] if row else 0

            row = conn.execute("SELECT COUNT(*) FROM search_blogs").fetchone()
            blog_indexed_count = row[0] if row else 0

            row = conn.execute(
                "SELECT value FROM search_meta WHERE key = 'last_full_build'"
            ).fetchone()
            if row:
                last_build = row[0]
        except sqlite3.Error as e:
            logger.warning("search_status_unreadable", **_error_codes(e))

        db_size = 0
        if self._db_path.exists():
            db_size = self._db_path.stat().st_size

        return {
            "indexed_count": indexed_count,
            "blog_indexed_count": blog_indexed_count,
            "last_build": last_build,
            "is_building": self._building,
            "db_size_bytes": db_size,
        }

    def _close_read_conn_sync(self) -> None:
        """Close the read connection from its OWNING thread (read executor).

        The read connection is created with ``check_same_thread=True`` on the
        read-executor thread, so it must be closed there — closing it from the
        write executor raises
        ``sqlite3.ProgrammingError``.  :meth:`_replace_index_sync` calls it first.
        """
        if self._read_conn is not None:
            self._read_conn.close()
            self._read_conn = None

    def _replace_index_sync(self) -> Tuple[int, bool]:
        """Put an empty index file in place of the current one, keeping ``read_states``.

        Returns how many read states the new file has, and whether they are all
        that the old one had. Runs on the read executor and waits for the write
        executor, so neither connection can be reopened on the old file meanwhile.
        """
        self._close_read_conn_sync()
        return self._write_executor.submit(self._replace_index_file_sync).result()

    def _replace_index_file_sync(self) -> Tuple[int, bool]:
        """The write executor's half of :meth:`_replace_index_sync`.

        The new file is complete before it takes the old one's place, so an
        error on the way leaves the old file, with its read states, where it is.
        """
        rows, complete = self._read_old_states_sync()
        refill = [] if complete else _read_states_from_app_state()
        new_path = self._db_path.with_name(self._db_path.name + ".new")
        for suffix in ("", "-wal", "-shm"):
            new_path.with_name(new_path.name + suffix).unlink(missing_ok=True)
        conn = self._open_conn(new_path)
        try:
            # IGNORE: a row out of a damaged table may break a constraint.
            # The app's own state comes last and wins.
            for verb, states in (("IGNORE", rows), ("REPLACE", refill)):
                conn.executemany(
                    f"INSERT OR {verb} INTO read_states ({_READ_STATE_COLUMNS}) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    states,
                )
            if not complete:
                conn.execute(
                    "INSERT INTO search_meta (key, value) VALUES (?, ?)",
                    (_STATES_LOST_KEY, datetime.now(timezone.utc).isoformat()),
                )
            conn.commit()
            kept = conn.execute("SELECT COUNT(*) FROM read_states").fetchone()[0]
            self._merge_log(conn)
        finally:
            conn.close()
        if self._conn is not None:
            self._conn.close()
            self._conn = None
        for suffix in ("-wal", "-shm"):
            # First: a leftover log of the old file must not meet the new one.
            self._db_path.with_name(self._db_path.name + suffix).unlink(missing_ok=True)
        new_path.replace(self._db_path)
        return kept, complete

    @staticmethod
    def _merge_log(conn: sqlite3.Connection) -> None:
        """Move everything *conn* has written into the main file, or raise.

        Only the main file takes the old index's place. ``close()`` merges the log
        too, but says nothing when that fails (a full disk).
        """
        try:
            busy, in_log, merged = conn.execute(
                "PRAGMA wal_checkpoint(TRUNCATE)"
            ).fetchone()
            if busy or in_log != merged:
                raise sqlite3.OperationalError("the log was not merged")
        except sqlite3.Error as e:
            logger.warning(
                "search_index_replace_postponed",
                reason="log_not_merged",
                **_error_codes(e),
            )
            raise

    def _read_old_states_sync(self) -> Tuple[List[Any], bool]:
        """The ``read_states`` rows of the current file, and whether that is all of them.

        Rows read before damage was met are kept. An error that does not prove
        anything about the file (locked, I/O) is raised: the file must stay.
        """
        rows: List[Any] = []
        if not self._db_path.exists():
            return rows, False
        conn = sqlite3.connect(str(self._db_path))
        try:
            conn.text_factory = lambda raw: raw.decode("utf-8", "replace")
            for row in conn.execute(f"SELECT {_READ_STATE_COLUMNS} FROM read_states"):
                rows.append(row)
            lost = conn.execute(
                "SELECT 1 FROM search_meta WHERE key = ?", (_STATES_LOST_KEY,)
            ).fetchone()
            complete = lost is None
        except sqlite3.Error as e:
            # SQLITE_ERROR: there is no such table, so nothing to keep.
            if not _is_damage(e) and _sqlite_code(e) != sqlite3.SQLITE_ERROR:
                logger.warning(
                    "search_index_replace_postponed",
                    reason="read_states_unreadable",
                    **_error_codes(e),
                )
                raise
            logger.warning("search_read_states_lost", kept=len(rows), **_error_codes(e))
            complete = False
        finally:
            conn.close()
        # Any other type of last_read_id would compare as "everything is read".
        usable = [row for row in rows if is_int_id(row[3])]
        return usable, complete and len(usable) == len(rows)

    def _clear_db_sync(self) -> None:
        """Close connections and delete the DB file, read states included.

        The app does not call this: :meth:`rebuild` and a damaged index go
        through :meth:`_replace_index_sync`, which keeps the read states.

        The write connection (``_conn``) is closed here on the write executor,
        which is where this method runs.  The read connection is normally
        closed separately on the read executor via ``_close_read_conn_sync``
        (SVC-I4) — closing it here would cross threads and raise
        ``sqlite3.ProgrammingError``.  We still clear it defensively when it
        happens to be owned by the current thread (e.g. single-threaded tests
        that call this method directly), swallowing the cross-thread error.
        """
        if self._conn is not None:
            self._conn.close()
            self._conn = None
        if self._read_conn is not None:
            try:
                self._read_conn.close()
                self._read_conn = None
            except sqlite3.ProgrammingError:
                # Owned by the read-executor thread; rebuild() closes it there.
                pass
        if self._db_path.exists():
            self._db_path.unlink()

    # ------------------------------------------------------------------
    # Read states
    # ------------------------------------------------------------------

    def _get_all_read_states_sync(self) -> Dict[str, Any]:
        conn = self._get_read_conn()
        rows = conn.execute(
            "SELECT service, group_id, member_id, last_read_id, read_count, revealed_ids, updated_at "
            "FROM read_states"
        ).fetchall()
        result = {}
        for r in rows:
            key = f"{r[0]}/{r[1]}/{r[2]}"
            result[key] = {
                "service": r[0],
                "group_id": r[1],
                "member_id": r[2],
                "last_read_id": r[3],
                "read_count": r[4],
                "revealed_ids": json.loads(r[5]) if r[5] else [],
                "updated_at": r[6],
            }
        return result

    def _upsert_read_state_sync(
        self,
        service: str,
        group_id: int,
        member_id: int,
        last_read_id: int,
        read_count: int,
        revealed_ids: List[int],
    ) -> None:
        conn = self._get_conn()
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO read_states (service, group_id, member_id, last_read_id, read_count, revealed_ids, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(service, group_id, member_id) DO UPDATE SET "
            "last_read_id=excluded.last_read_id, read_count=excluded.read_count, "
            "revealed_ids=excluded.revealed_ids, updated_at=excluded.updated_at",
            (
                service,
                group_id,
                member_id,
                last_read_id,
                read_count,
                json.dumps(revealed_ids),
                now,
            ),
        )
        conn.commit()

    def _batch_upsert_read_states_sync(self, entries: List[Dict[str, Any]]) -> int:
        conn = self._get_conn()
        now = datetime.now(timezone.utc).isoformat()
        count = 0
        for i in range(0, len(entries), _BATCH_SIZE):
            batch = entries[i : i + _BATCH_SIZE]
            for entry in batch:
                conn.execute(
                    "INSERT INTO read_states (service, group_id, member_id, last_read_id, read_count, revealed_ids, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(service, group_id, member_id) DO UPDATE SET "
                    "last_read_id=excluded.last_read_id, read_count=excluded.read_count, "
                    "revealed_ids=excluded.revealed_ids, updated_at=excluded.updated_at",
                    (
                        entry["service"],
                        entry["group_id"],
                        entry["member_id"],
                        entry.get("last_read_id", 0),
                        entry.get("read_count", 0),
                        json.dumps(entry.get("revealed_ids", [])),
                        now,
                    ),
                )
                count += 1
            conn.commit()
        return count

    # ------------------------------------------------------------------
    # Members list (sync, runs in executor)
    # ------------------------------------------------------------------

    def _get_members_readonly(self) -> Dict[str, Any]:
        """Get members using a short-lived read-only connection.

        Used when the main executor is busy with a full build, so we can
        still serve (partial) data from committed rows without blocking.
        """
        conn = sqlite3.connect(str(self._db_path))
        _configure_connection(conn)
        try:
            return self._get_members_from_conn(conn)
        finally:
            conn.close()

    def _get_members_sync(self) -> Dict[str, Any]:
        """Get all indexed members and services for the filter autocomplete."""
        return self._get_members_from_conn(self._get_read_conn())

    @staticmethod
    def _get_members_from_conn(conn: sqlite3.Connection) -> Dict[str, Any]:
        """Shared implementation for member queries given a connection."""
        # Members — consolidate by (service, member_name) since the same person
        # can have different member_ids in messages vs blogs.
        # blog_member_id: the member_id from blogs specifically, used for canonical ordering.
        member_rows = conn.execute(
            "SELECT service, MAX(group_id) as group_id, member_name as group_name, "
            "GROUP_CONCAT(DISTINCT member_id) as member_ids, member_name, COUNT(*) as message_count, "
            "MIN(CASE WHEN source = 'blog' THEN member_id END) as blog_member_id "
            "FROM ("
            "  SELECT service, group_id, group_name, member_id, member_name, 'msg' as source FROM search_messages "
            "  UNION ALL "
            "  SELECT service, 0 as group_id, member_name as group_name, member_id, member_name, 'blog' as source FROM search_blogs"
            ") "
            "GROUP BY service, member_name "
            "ORDER BY service, blog_member_id, member_name"
        ).fetchall()

        members = [
            {
                "service": r[0],
                "group_id": r[1],
                "group_name": r[2],
                "member_id": int(r[3].split(",")[0]),
                "member_ids": [int(x) for x in r[3].split(",")],
                "member_name": r[4],
                "message_count": r[5],
                "blog_member_id": r[6],
            }
            for r in member_rows
        ]

        # Services — count unique members by name (not by ID, since same person
        # can have different IDs in messages vs blogs).
        service_rows = conn.execute(
            "SELECT service, COUNT(DISTINCT member_name) as member_count, COUNT(*) as message_count "
            "FROM ("
            "  SELECT service, member_name FROM search_messages "
            "  UNION ALL "
            "  SELECT service, member_name FROM search_blogs"
            ") "
            "GROUP BY service "
            "ORDER BY service"
        ).fetchall()

        services = [
            {
                "service": r[0],
                "member_count": r[1],
                "message_count": r[2],
            }
            for r in service_rows
        ]

        return {"members": members, "services": services}

    def _check_missing_services_sync(self) -> set:
        """Check for services in output dir not yet in the search index."""
        conn = self._get_read_conn()

        indexed_services: set[str] = set()
        for row in conn.execute("SELECT DISTINCT service FROM search_messages"):
            indexed_services.add(row[0])
        for row in conn.execute("SELECT DISTINCT service FROM search_blogs"):
            indexed_services.add(row[0])

        output_dir = get_output_dir()
        if not output_dir.exists():
            return set()

        available_services: set[str] = set()
        for d in output_dir.iterdir():
            if d.is_dir() and (d / "messages").exists():
                sid = self._resolve_service_id(d.name)
                if sid:
                    available_services.add(sid)

        return available_services - indexed_services

    # ------------------------------------------------------------------
    # Public async API
    # ------------------------------------------------------------------

    def _needs_build(self) -> bool:
        """Check if the index needs a full build (missing DB or incomplete previous build).

        Blocking (opens a short-lived connection of its own): the event loop
        uses :meth:`_check_needs_build`. A locked file says nothing about the
        index, so it is no reason to rebuild.
        """
        if not self._db_path.exists():
            return True
        try:
            conn = sqlite3.connect(str(self._db_path))
            try:
                _configure_connection(conn)
                row = conn.execute(
                    "SELECT value FROM search_meta WHERE key = 'last_full_build'"
                ).fetchone()
                return row is None
            finally:
                conn.close()
        except Exception as e:
            if _sqlite_code(e) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                logger.info("search_index_check_busy")
                return False
            if _is_damage(e):
                self._note_damage()
            return True

    async def _check_needs_build(self) -> bool:
        """:meth:`_needs_build` off the event loop; ``False`` once shutting down."""
        if is_shutting_down():
            return False
        if self._damaged:
            return True
        return await asyncio.wrap_future(self._read_executor.submit(self._needs_build))

    def _build_retry_in(self) -> float:
        """Seconds until an automatic full build may start.

        It waits after a failed one (longer from the second in a row on), and a
        damaged file waits until the last replacement is old enough.
        """
        now = time.monotonic()
        wait = 0.0
        if self._build_failed_at is not None:
            pause = (
                _BUILD_RETRY_FIRST_S
                if self._build_failures <= 1
                else _BUILD_RETRY_AFTER_S
            )
            wait = self._build_failed_at + pause - now
        if self._damaged and self._discarded_at is not None:
            wait = max(wait, self._discarded_at + _DISCARD_INTERVAL_S - now)
        return max(0.0, wait)

    def _note_build_failure(self) -> None:
        self._build_failures += 1
        self._build_failed_at = time.monotonic()
        # The retry after the pause may cover these services.
        self._missing_tried.clear()

    def _start_build(self, trigger: str) -> bool:
        """Start an automatic full build in the background, if one may start.

        A full build empties the index first, so one that keeps failing must not
        be started by every search and sync: after a failure it waits
        :meth:`_build_retry_in` seconds. A rebuild the user asks for (:meth:`rebuild`)
        does not come through here. C1c: never spawn a NEW writer once shutdown
        has begun -- it would still be writing search_index.db after
        quiesce_writers()/data_lock.release().
        """
        if self._building or self._build_lock.locked() or is_shutting_down():
            return False
        retry_in = self._build_retry_in()
        if retry_in > 0:
            logger.info(
                "search_build_skipped",
                trigger=trigger,
                reason="recent_failure",
                failures=self._build_failures,
                retry_in_s=round(retry_in),
            )
            return False
        logger.info("search_build_started", trigger=trigger)
        asyncio.create_task(self._build_in_background())
        return True

    def _note_damage(self) -> None:
        """Remember that a read found the index file damaged (any thread).

        The next build then replaces the file. Damage found again soon after a
        replacement counts as a failed build, and the next replacement waits.
        """
        if self._building:
            return
        known = self._damaged
        self._damaged = True
        again = (
            self._discarded_at is not None
            and time.monotonic() - self._discarded_at < _DISCARD_INTERVAL_S
        )
        logger.warning("search_index_damaged", again=again)
        if again and not known:
            self._note_build_failure()

    async def _discard_damaged_index(self) -> None:
        """Replace the damaged file before a build (:meth:`_replace_index_sync`)."""
        loop = asyncio.get_running_loop()
        kept, complete = await loop.run_in_executor(
            self._read_executor, self._replace_index_sync
        )
        self._damaged = False
        self._discarded_at = time.monotonic()
        logger.warning(
            "search_index_discarded",
            reason="damaged",
            read_states=kept,
            read_states_complete=complete,
        )

    async def search(
        self,
        query: str,
        service: Optional[str] = None,
        group_id: Optional[int] = None,
        member_id: Optional[int] = None,
        limit: int = 50,
        offset: int = 0,
        *,
        services: Optional[List[str]] = None,
        member_ids: Optional[List[int]] = None,
        member_filters: Optional[List[tuple]] = None,
        exact_only: bool = False,
        exclude_unread: bool = False,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        content_type: str = "all",
    ) -> Dict[str, Any]:
        """Search the index; raises :class:`SearchQueryError` when a query fails.

        Message results carry the names their folders have on disk now. While
        the index is unfinished the answer has ``is_building``; when its last
        build failed and the next one has to wait, the search fails instead of
        passing part of the index off as everything.
        """
        # Failsafe: if the full build never completed, trigger one.
        # Unlike before, we still return partial results via the read
        # executor (which uses a separate connection, not blocked by writes).
        needs_build = await self._check_needs_build()
        if (
            needs_build
            and not self._start_build("search")
            and not self._building
            and self._build_retry_in() > 0
        ):
            raise SearchQueryError("index_unfinished")
        building_answer: Dict[str, Any] = {
            "query": query,
            "normalized_query": "",
            "total_count": 0,
            "results": [],
            "has_more": False,
            "is_building": True,
        }
        # If the DB doesn't exist at all yet, return empty immediately
        if not self._db_path.exists():
            return building_answer
        loop = asyncio.get_running_loop()

        def run() -> Dict[str, Any]:
            found = self._search_sync(
                query,
                service,
                group_id,
                member_id,
                limit,
                offset,
                services=services,
                member_ids=member_ids,
                member_filters=member_filters,
                exact_only=exact_only,
                exclude_unread=exclude_unread,
                date_from=date_from,
                date_to=date_to,
                content_type=content_type,
                conn=self._get_read_conn(),
            )
            _use_current_folder_names(found["results"], get_output_dir())
            return found

        try:
            result = await loop.run_in_executor(self._read_executor, run)
        except (SearchQueryError, sqlite3.Error) as e:
            if _is_damage(e):
                self._note_damage()
                if self._building or self._start_build("damaged_index"):
                    return building_answer
            if isinstance(e, SearchQueryError):
                raise
            logger.warning("search_query_failed", stage="open", **_error_codes(e))
            raise SearchQueryError("open") from e
        if self._building or needs_build:
            result["is_building"] = True
        return result

    async def build_full_index(self) -> int:
        """Run full index build in a separate **process** (own GIL)."""
        if self._build_lock.locked():
            logger.debug("Full index build already in progress, skipping")
            return 0
        async with self._build_lock:
            self._building = True
            try:
                if self._damaged:
                    await self._discard_damaged_index()
                stats = await self._run_in_build_pool(
                    _build_full_index_process_stats,
                    str(self._db_path),
                    str(get_output_dir()),
                )
                count, refused = stats
                if refused:
                    logger.warning("search_blog_path_refused", count=refused)
                _log_skips("full", stats)
                self._build_failed_at = None
                self._build_failures = 0
                logger.info("Full search index built (process)", count=count)
                return count
            except Exception as e:
                if self._closed or is_shutting_down():
                    # Shutdown ends the worker on purpose; the next start rebuilds.
                    logger.info("search_build_interrupted", reason="shutting_down")
                    raise
                if _is_damage(e):
                    self._damaged = True
                self._note_build_failure()
                logger.error(
                    "Full index build failed",
                    failures=self._build_failures,
                    **_error_codes(e),
                )
                raise
            finally:
                self._building = False

    async def _build_in_background(self) -> None:
        """An automatic build: its failure is logged and remembered, not raised."""
        try:
            await self.build_full_index()
        except Exception:
            # build_full_index has logged it.
            pass

    async def index_members(
        self,
        members: List[Tuple[Dict, Dict]],
        service: str,
        *,
        full_member_scan: Iterable[Tuple[int, int]] = (),
    ) -> IndexedCount:
        """Incremental message index in a separate **process** (own GIL).

        Members whose ``(group_id, member_id)`` is in *full_member_scan* skip
        the max-message-id watermark and index every message not yet present
        (for messages merged in below the watermark, e.g. backfill); their
        rows for messages withdrawn since indexing are removed. Returns the
        number of messages indexed; its ``unread`` names the members that could not
        be read and are still to be indexed (:class:`IndexedCount`).
        """
        output_dir = get_output_dir()
        # Serialize member dicts to JSON for cross-process transfer
        members_json = json.dumps([[g, m] for g, m in members])
        stats = await self._run_in_build_pool(
            _index_members_process_stats,
            str(self._db_path),
            str(output_dir),
            members_json,
            service,
            json.dumps([[g, m] for g, m in full_member_scan]),
        )
        count, purged = stats
        _log_skips("messages", stats)
        logger.info(
            "Incremental index update (process)",
            service=service,
            new_messages=count,
            hidden_purged=purged,
        )
        # Primary trigger: if a full build has never completed (fresh install),
        # run one now in the background.
        if await self._check_needs_build():
            self._start_build("index_members")
        indexed = IndexedCount(count)
        indexed.unread = frozenset(getattr(stats, "unread", ()))
        return indexed

    async def index_blogs_for_service(self, service: str) -> int:
        """Incremental blog index in a separate **process** (own GIL)."""
        output_dir = get_output_dir()
        stats = await self._run_in_build_pool(
            _index_blogs_for_service_process_stats,
            str(self._db_path),
            str(output_dir),
            service,
        )
        count, refused = stats
        if refused:
            logger.warning("search_blog_path_refused", count=refused)
        _log_skips("blogs", stats)
        logger.info("Blog index updated (process)", service=service, new_blogs=count)
        return count

    async def get_status(self) -> Dict[str, Any]:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._read_executor, self._get_status_sync)

    async def rebuild(self) -> None:
        """Start the index over with an empty file (read states are kept)."""
        loop = asyncio.get_running_loop()
        # The read connection is closed on its OWNING thread (the read executor);
        # closing it from the write executor raises sqlite3.ProgrammingError
        # and permanently breaks rebuild for the session (SVC-I4).
        await loop.run_in_executor(self._read_executor, self._replace_index_sync)
        self._damaged = False
        # Rebuild in process pool
        await self.build_full_index()

    async def get_all_read_states(self) -> Dict[str, Any]:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            self._read_executor, self._get_all_read_states_sync
        )

    async def upsert_read_state(
        self,
        service: str,
        group_id: int,
        member_id: int,
        last_read_id: int,
        read_count: int,
        revealed_ids: List[int],
    ) -> None:
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(
            self._executor,
            self._upsert_read_state_sync,
            service,
            group_id,
            member_id,
            last_read_id,
            read_count,
            revealed_ids,
        )

    async def batch_upsert_read_states(self, entries: List[Dict[str, Any]]) -> int:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            self._executor, self._batch_upsert_read_states_sync, entries
        )

    async def get_members(self) -> Dict[str, Any]:
        # Read executor uses a separate connection, so reads never block
        # behind writes — no need for the _get_members_readonly workaround.
        if not self._db_path.exists():
            return {"members": [], "services": [], "is_building": self._building}
        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(self._read_executor, self._get_members_sync)
        if self._building:
            result["is_building"] = True
        # Check for unindexed services and trigger rebuild if needed. A service
        # still without rows after a build has nothing to index: no second try.
        missing = await loop.run_in_executor(
            self._read_executor, self._check_missing_services_sync
        )
        if missing - self._missing_tried:
            if self._start_build("unindexed_services"):
                self._missing_tried |= missing
        elif missing:
            logger.info(
                "search_build_skipped",
                trigger="unindexed_services",
                reason="already_tried",
                count=len(missing),
            )
        return result


# ------------------------------------------------------------------
# Singleton
# ------------------------------------------------------------------

_search_service: Optional[SearchService] = None


def get_search_service() -> SearchService:
    """The shared service. Cheap: the reading dictionary loads on the read thread."""
    global _search_service
    if _search_service is None:
        db_path = get_app_data_dir() / "search_index.db"
        _search_service = SearchService(db_path)
        # Every caller is on an event loop, and the load takes seconds. The read
        # thread is the one that uses the dictionary (snippets).
        _search_service._read_executor.submit(_search_service._warm_dictionary)
    return _search_service


def shutdown_search_service() -> None:
    """Close DB connections and executors. Called on app shutdown.

    I1: the write barrier's guarantee is "no write after release", so every
    writer here must be confirmed DEAD (not merely asked to stop) before
    this function returns. This function is only ever invoked off the event
    loop (via ``asyncio.to_thread`` in ``stop_search_service``), so blocking
    here to actually join workers cannot stall the UI/event loop.
    """
    global _search_service
    if _search_service is not None:
        logger.info("search_service_shutdown_start")
        # From here a dead build pool is no longer replaced, so this is the last one.
        with _search_service._pool_lock:
            _search_service._closed = True
            build_pool = _search_service._build_executor
        try:
            # wait=True: a submitted write (e.g. an in-flight read-state
            # upsert) must actually finish before we consider this writer
            # drained -- wait=False only stops accepting NEW work, it does
            # not wait for work already submitted to complete.
            _search_service._write_executor.shutdown(wait=True)
        except Exception:
            pass
        try:
            _search_service._read_executor.shutdown(wait=True)
        except Exception:
            pass
        try:
            # Listed first: shutdown() sets the pool's _processes to None.
            procs = list((getattr(build_pool, "_processes", None) or {}).values())
            build_pool.shutdown(wait=False, cancel_futures=True)
            # ProcessPoolExecutor spawns real child processes that survive
            # shutdown(wait=False). Force-terminate them so they don't hold
            # file handles open (which blocks the uninstaller on Windows) --
            # and, for the write barrier, so the build subprocess (which
            # writes search_index.db) is confirmed dead, not just signalled.
            for proc in procs:
                if proc.is_alive():
                    logger.debug("terminating_build_worker", pid=proc.pid)
                    proc.terminate()
                    proc.join(timeout=3)
                    if proc.is_alive():
                        logger.warning("force_killing_build_worker", pid=proc.pid)
                        proc.kill()
                        proc.join(timeout=3)
                        if proc.is_alive():
                            # Should not happen (SIGKILL/TerminateProcess is
                            # not interceptable) -- but if it does, this is
                            # exactly the case the write barrier cares about:
                            # log loudly rather than silently assuming dead.
                            logger.error(
                                "build_worker_still_alive_after_kill",
                                pid=proc.pid,
                            )
        except Exception as e:
            logger.error("search_build_worker_stop_failed", error_type=type(e).__name__)
        try:
            if _search_service._conn is not None:
                _search_service._conn.close()
                _search_service._conn = None
        except Exception:
            pass
        try:
            if _search_service._read_conn is not None:
                _search_service._read_conn.close()
                _search_service._read_conn = None
        except Exception:
            pass
        _search_service = None
        logger.info("search_service_shutdown_complete")


async def stop_search_service() -> None:
    """Shutdown-barrier hook: close executors/connections, returning only
    once the search service can no longer write.

    ``shutdown_search_service()`` is synchronous and can block briefly
    (joining terminated build-worker processes) — run it off the event loop
    via ``asyncio.to_thread`` so the write barrier can await it without
    stalling the loop. Idempotent: a no-op if already shut down.
    """
    await asyncio.to_thread(shutdown_search_service)
