"""Search service for Japanese fuzzy search over synced message content."""

import asyncio
import json
import multiprocessing
import re
import sqlite3
import time
import unicodedata
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timezone
from html import escape as _html_escape, unescape
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

import jaconv
import structlog

from backend.services.platform import get_app_data_dir
from backend.services.path_resolver import get_output_dir
from backend.services.safe_paths import (
    blog_date,
    blog_folder_or_none,
    member_folder_or_none,
)
from backend.services.service_utils import (
    get_service_display_name,
    get_service_identifier,
)
from backend.services.message_visibility import is_hidden_message
from backend.services.shutdown_state import is_shutting_down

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


def _build_full_index_process(db_path_str: str, output_dir_str: str) -> int:
    """:func:`_build_full_index_process_stats` returning only the message count."""
    return _build_full_index_process_stats(db_path_str, output_dir_str)[0]


def _build_full_index_process_stats(
    db_path_str: str, output_dir_str: str
) -> tuple[int, int]:
    """Full message + blog index build. Runs in a **separate process** so
    pykakasi CPU work cannot hold the main process's GIL.

    Opens its own SQLite connection (WAL mode) and pykakasi instance.
    Returns ``(messages indexed, blog index entries refused)``. The refused
    count is for the parent to log: a spawned worker has no structlog setup,
    so anything it logs is lost.
    """
    import pykakasi

    kakasi = pykakasi.kakasi()
    db_path = Path(db_path_str)
    output_dir = Path(output_dir_str)

    if not output_dir.exists():
        return 0, 0

    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA busy_timeout=30000")
    _configure_connection(conn)
    conn.executescript(_SCHEMA_SQL)
    _migrate_add_type_column(conn)

    # Full rebuild-over-existing: clear stale rows so INSERT OR REPLACE cannot
    # leave orphaned FTS entries (belt-and-suspenders alongside
    # recursive_triggers=ON, which also fires the delete triggers on replace).
    conn.execute("DELETE FROM search_messages")
    conn.execute("DELETE FROM search_blogs")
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

                try:
                    with open(msg_file, "r", encoding="utf-8") as f:
                        data = json.load(f)
                except Exception:
                    continue

                for msg in data.get("messages", []):
                    if is_hidden_message(msg):
                        continue
                    content = msg.get("content")
                    if content is None:
                        continue
                    try:
                        normalized = _normalize_with_readings_standalone(
                            kakasi, content
                        )
                    except Exception:
                        normalized = content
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
    blog_count, blogs_refused = _build_blog_index_process(conn, kakasi, output_dir)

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
    return count, blogs_refused


def _build_blog_index_process(
    conn: sqlite3.Connection,
    kakasi_inst: Any,
    output_dir: Path,
) -> tuple[int, int]:
    """Blog index build inside the worker process (called by _build_full_index_process_stats).

    Returns ``(blogs indexed, index entries refused as unsafe folder names)``;
    it logs nothing about the refusals (the parent does).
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

        try:
            with open(index_file, "r", encoding="utf-8") as f:
                index_data = json.load(f)
        except Exception:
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

                try:
                    with open(blog_json_path, "r", encoding="utf-8") as f:
                        blog_data = json.load(f)
                except Exception:
                    continue

                meta = blog_data.get("meta", {})
                html_content = blog_data.get("content", {}).get("html", "")
                title = meta.get("title", entry.get("title", ""))
                blog_url = meta.get("url", entry.get("url", ""))
                plain_content = _strip_html(html_content)
                content_normalized = _normalize_with_readings_standalone(
                    kakasi_inst, plain_content
                )
                title_normalized = (
                    _normalize_with_readings_standalone(kakasi_inst, title)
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
) -> tuple[int, int]:
    """Incremental blog index for one service. Runs in a separate process.

    Returns ``(blogs indexed, index entries refused as unsafe folder names)``;
    the parent logs the refusals (a spawned worker has no structlog setup).
    """
    import pykakasi

    kakasi = pykakasi.kakasi()
    db_path = Path(db_path_str)
    output_dir = Path(output_dir_str)

    if not output_dir.exists():
        return 0, 0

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
        return 0, 0

    blogs_dir = service_dir / "blogs"
    index_path = blogs_dir / "index.json"
    if not blogs_dir.is_dir() or not index_path.exists():
        return 0, 0

    try:
        with open(index_path, "r", encoding="utf-8") as f:
            index_data = json.load(f)
    except Exception:
        return 0, 0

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
            content_normalized = _normalize_with_readings_standalone(
                kakasi, plain_content
            )
            title_normalized = (
                _normalize_with_readings_standalone(kakasi, title) if title else ""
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
    return total, refused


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
) -> tuple[int, int]:
    """Incremental message index for changed members. Runs in a separate process.

    Returns ``(indexed, hidden_purged)``.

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
    """
    import pykakasi

    kakasi = pykakasi.kakasi()
    db_path = Path(db_path_str)
    output_dir = Path(output_dir_str)

    if not output_dir.exists():
        return 0, 0

    members: list[list] = json.loads(members_json)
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

    # Batch query: max indexed message_id per member
    max_indexed_ids: dict[tuple, int] = {}
    for row in conn.execute(
        "SELECT group_id, member_id, MAX(message_id) FROM search_messages "
        "WHERE service = ? GROUP BY group_id, member_id",
        (service,),
    ):
        max_indexed_ids[(row[0], row[1])] = row[2]

    count = 0
    purged = 0
    batch: list[Tuple[Any, ...]] = []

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

        msg_file = (
            output_dir
            / service_display
            / "messages"
            / f"{gid} {g_name}"
            / f"{mid} {m_name}"
            / "messages.json"
        )
        if not msg_file.exists():
            continue

        try:
            with open(msg_file, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            continue

        for msg in data.get("messages", []):
            if is_hidden_message(msg):
                # already_indexed is only filled for full-scan members.
                if msg.get("id") in already_indexed:
                    purge_ids.append(msg.get("id"))
                continue
            msg_id = msg.get("id")
            if msg_id is None or msg_id <= max_indexed_id or msg_id in already_indexed:
                continue
            content = msg.get("content")
            if content is None:
                continue
            try:
                normalized = _normalize_with_readings_standalone(kakasi, content)
            except Exception:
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
    return count, purged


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
        self._build_executor = ProcessPoolExecutor(
            max_workers=1, mp_context=multiprocessing.get_context("spawn")
        )
        # Legacy alias kept for any code that still references _executor
        self._executor = self._write_executor
        self._kakasi: Any = None
        self._aliases: Dict[str, Any] = self._load_aliases()

    # ------------------------------------------------------------------
    # Connection
    # ------------------------------------------------------------------

    def _get_conn(self) -> sqlite3.Connection:
        """Get the write connection (used by write executor only)."""
        if self._conn is None:
            self._db_path.parent.mkdir(parents=True, exist_ok=True)
            self._conn = sqlite3.connect(str(self._db_path))
            _configure_connection(self._conn)
            self._conn.executescript(_SCHEMA_SQL)
            _migrate_add_type_column(self._conn)
        return self._conn

    def _get_read_conn(self) -> sqlite3.Connection:
        """Get the read connection (used by read executor only).

        Separate from the write connection so reads never block behind
        writes.  SQLite WAL mode allows concurrent readers.
        """
        if self._read_conn is None:
            self._db_path.parent.mkdir(parents=True, exist_ok=True)
            self._read_conn = sqlite3.connect(str(self._db_path))
            _configure_connection(self._read_conn)
            self._read_conn.executescript(_SCHEMA_SQL)
            _migrate_add_type_column(self._read_conn)
        return self._read_conn

    # ------------------------------------------------------------------
    # Kakasi lazy init
    # ------------------------------------------------------------------

    def _get_kakasi(self) -> Any:
        if self._kakasi is None:
            import pykakasi

            self._kakasi = pykakasi.kakasi()
            logger.info("pykakasi initialized")
        return self._kakasi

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
        """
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

        When *raw_rows_only* is True, returns lightweight dicts without
        snippet computation (used by the merged "all" code path to defer
        expensive work until after pagination).
        """
        # NOTE: Must use read connection — this method runs in the read executor
        # thread via _search_sync(). Using _get_conn() (write connection) causes
        # SQLite thread-safety errors. If adding a third connection or executor,
        # refactor to pass the connection as a parameter instead.
        conn = self._get_read_conn()

        normalized_query = self._normalize_query(query)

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

        if len(normalized_query) >= 3:
            # FTS5 MATCH — every term is one escaped phrase string
            if exact_only:
                match_expr = f"{{title content}}: {_fts_phrase(query.lower())}"
            else:
                match_expr = (
                    "{title title_normalized content content_normalized}: "
                    + _fts_phrase(normalized_query)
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
            # LIKE fallback
            like_clauses: list[str] = []
            if exact_only:
                like_clauses.append(
                    "(b.title LIKE ? ESCAPE '\\' OR b.content LIKE ? ESCAPE '\\')"
                )
                all_params.extend([_like_contains(query), _like_contains(query)])
            else:
                like_clauses.append(
                    "(b.title LIKE ? ESCAPE '\\' "
                    "OR b.title_normalized LIKE ? ESCAPE '\\' "
                    "OR b.content LIKE ? ESCAPE '\\' "
                    "OR b.content_normalized LIKE ? ESCAPE '\\')"
                )
                all_params.extend(
                    [
                        _like_contains(query),
                        _like_contains(normalized_query),
                        _like_contains(query),
                        _like_contains(normalized_query),
                    ]
                )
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
        try:
            row = conn.execute(count_sql, list(all_params)).fetchone()
            total_count = row[0] if row else 0
        except Exception as e:
            logger.warning("Blog search count query failed", error=str(e))
            total_count = 0

        # --- Paginated results ---
        if limit > 0:
            page_sql = f"{data_sql} LIMIT ? OFFSET ?"
            page_params = list(all_params) + [limit, offset]
        else:
            # limit=0 means fetch all (used for merged "all" queries)
            page_sql = data_sql
            page_params = list(all_params)

        try:
            rows = conn.execute(page_sql, page_params).fetchall()
        except Exception as e:
            logger.warning("Blog search query failed", error=str(e))
            rows = []

        # --- Build results ---
        results: list[Dict[str, Any]] = []
        for r in rows:
            title = r[1] or ""
            title_norm = r[2] or ""
            content = r[3] or ""
            content_norm = r[4] or ""

            # Determine match_type for ordering (exact > reading)
            query_lower = query.lower()
            has_exact = query_lower in title.lower() or query_lower in content.lower()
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
            try:
                rs_rows = conn.execute(
                    "SELECT service, group_id, revealed_ids FROM read_states "
                    "WHERE revealed_ids != '[]'"
                ).fetchall()
                for svc_id, gid, rids_json in rs_rows:
                    try:
                        ids = json.loads(rids_json)
                    except Exception:
                        continue
                    if ids:
                        revealed_by_scope.setdefault((svc_id, gid), set()).update(ids)
            except Exception:
                pass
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
                filter_clauses.append(
                    "(rs.last_read_id IS NULL "
                    "OR m.message_id <= rs.last_read_id "
                    f"OR {' OR '.join(reveal_parts)})"
                )
            else:
                filter_clauses.append(
                    "(rs.last_read_id IS NULL OR m.message_id <= rs.last_read_id)"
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
                match_parts = []
                for w in words:
                    norm_w = self._normalize_query(w)
                    if exact_only:
                        # Exact match only -- literal substring match in original
                        # text, NOT Levenshtein fuzzy search. Skips
                        # pronunciation/reading-based matching via
                        # pykakasi-normalized kana column.
                        match_parts.append(f"{{content}}: {_fts_phrase(w.lower())}")
                    elif _is_romaji(w) and len(w) >= 3:
                        # Search both English content and reading
                        match_parts.append(
                            f"({{content}}: {_fts_phrase(w.lower())} OR "
                            f"{{content content_normalized}}: {_fts_phrase(norm_w)})"
                        )
                    else:
                        match_parts.append(
                            f"{{content content_normalized}}: {_fts_phrase(norm_w)}"
                        )
                match_expr = " AND ".join(match_parts)
                data_sql = (
                    "SELECT m.message_id, m.content, m.content_normalized, "
                    "m.service, m.group_id, m.group_name, m.member_id, m.member_name, "
                    "m.timestamp, m.type, 0 as match_type "
                    "FROM search_fts f "
                    "JOIN search_messages m ON f.rowid = m.rowid "
                    f"{unread_join_sql}"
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
        count_params = list(all_params)
        try:
            row = conn.execute(count_sql, count_params).fetchone()
            total_count = row[0] if row else 0
        except Exception as e:
            logger.warning("Search count query failed", error=str(e))
            total_count = 0

        page_sql = f"{data_sql} LIMIT ? OFFSET ?"
        page_params = list(all_params) + [limit, offset]

        try:
            rows = conn.execute(page_sql, page_params).fetchall()
        except Exception as e:
            logger.warning("Search query failed", error=str(e))
            rows = []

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
            try:
                all_msg_rows = conn.execute(data_sql, list(all_params)).fetchall()
            except Exception as e:
                logger.warning("Search full query failed for merge", error=str(e))
                all_msg_rows = rows  # fall back to paginated results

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
        conn = self._get_read_conn()
        row = conn.execute("SELECT COUNT(*) FROM search_messages").fetchone()
        indexed_count = row[0] if row else 0

        row = conn.execute("SELECT COUNT(*) FROM search_blogs").fetchone()
        blog_indexed_count = row[0] if row else 0

        last_build = None
        row = conn.execute(
            "SELECT value FROM search_meta WHERE key = 'last_full_build'"
        ).fetchone()
        if row:
            last_build = row[0]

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
        write executor (as ``_clear_db_sync`` runs) raises
        ``sqlite3.ProgrammingError``.  ``rebuild`` submits this to the read
        executor before clearing the DB.
        """
        if self._read_conn is not None:
            self._read_conn.close()
            self._read_conn = None

    def _clear_db_sync(self) -> None:
        """Close connections and delete the DB file. Used before rebuild.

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

        Uses a separate short-lived connection to avoid thread-affinity issues
        with the main ``_conn`` (which lives in the executor thread).
        """
        if not self._db_path.exists():
            return True
        try:
            conn = sqlite3.connect(str(self._db_path))
            _configure_connection(conn)
            try:
                row = conn.execute(
                    "SELECT value FROM search_meta WHERE key = 'last_full_build'"
                ).fetchone()
                return row is None
            finally:
                conn.close()
        except Exception:
            return True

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
        # Failsafe: if the full build never completed, trigger one.
        # Unlike before, we still return partial results via the read
        # executor (which uses a separate connection, not blocked by writes).
        # C1c: never spawn a NEW writer once shutdown has begun -- an
        # untracked task created here would still be running (and writing
        # search_index.db) after quiesce_writers()/data_lock.release().
        if self._needs_build() and not self._building and not is_shutting_down():
            logger.info(
                "Full index missing at search time, triggering background build (failsafe)"
            )
            asyncio.create_task(self.build_full_index())
        # If the DB doesn't exist at all yet, return empty immediately
        if not self._db_path.exists():
            return {
                "query": query,
                "normalized_query": "",
                "total_count": 0,
                "results": [],
                "has_more": False,
                "is_building": True,
            }
        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(
            self._read_executor,
            lambda: self._search_sync(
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
            ),
        )
        if self._building:
            result["is_building"] = True
        return result

    async def build_full_index(self) -> int:
        """Run full index build in a separate **process** (own GIL)."""
        if self._build_lock.locked():
            logger.debug("Full index build already in progress, skipping")
            return 0
        async with self._build_lock:
            self._building = True
            loop = asyncio.get_running_loop()
            output_dir = get_output_dir()
            try:
                count, refused = await loop.run_in_executor(
                    self._build_executor,
                    _build_full_index_process_stats,
                    str(self._db_path),
                    str(output_dir),
                )
                if refused:
                    logger.warning("search_blog_path_refused", count=refused)
                logger.info("Full search index built (process)", count=count)
                return count
            except Exception as e:
                logger.error("Full index build failed", error=str(e))
                raise
            finally:
                self._building = False

    async def index_members(
        self,
        members: List[Tuple[Dict, Dict]],
        service: str,
        *,
        full_member_scan: Iterable[Tuple[int, int]] = (),
    ) -> int:
        """Incremental message index in a separate **process** (own GIL).

        Members whose ``(group_id, member_id)`` is in *full_member_scan* skip
        the max-message-id watermark and index every message not yet present
        (for messages merged in below the watermark, e.g. backfill); their
        rows for messages withdrawn since indexing are removed. Returns the
        number of messages indexed.
        """
        loop = asyncio.get_running_loop()
        output_dir = get_output_dir()
        # Serialize member dicts to JSON for cross-process transfer
        members_json = json.dumps([[g, m] for g, m in members])
        count, purged = await loop.run_in_executor(
            self._build_executor,
            _index_members_process_stats,
            str(self._db_path),
            str(output_dir),
            members_json,
            service,
            json.dumps([[g, m] for g, m in full_member_scan]),
        )
        logger.info(
            "Incremental index update (process)",
            service=service,
            new_messages=count,
            hidden_purged=purged,
        )
        # Primary trigger: if a full build has never completed (fresh install),
        # run one now in the background. C1c: not during shutdown (see above).
        if (
            self._needs_build()
            and not self._build_lock.locked()
            and not is_shutting_down()
        ):
            logger.info("No full index found, triggering background build")
            asyncio.create_task(self.build_full_index())
        return count

    async def index_blogs_for_service(self, service: str) -> int:
        """Incremental blog index in a separate **process** (own GIL)."""
        loop = asyncio.get_running_loop()
        output_dir = get_output_dir()
        count, refused = await loop.run_in_executor(
            self._build_executor,
            _index_blogs_for_service_process_stats,
            str(self._db_path),
            str(output_dir),
            service,
        )
        if refused:
            logger.warning("search_blog_path_refused", count=refused)
        logger.info("Blog index updated (process)", service=service, new_blogs=count)
        return count

    async def get_status(self) -> Dict[str, Any]:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._read_executor, self._get_status_sync)

    async def rebuild(self) -> None:
        loop = asyncio.get_running_loop()
        # Close the read connection on its OWNING thread (the read executor);
        # closing it from the write executor raises sqlite3.ProgrammingError
        # and permanently breaks rebuild for the session (SVC-I4).
        await loop.run_in_executor(self._read_executor, self._close_read_conn_sync)
        # Close the write connection and delete DB on the write executor.
        await loop.run_in_executor(self._executor, self._clear_db_sync)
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
        # Check for unindexed services and trigger rebuild if needed
        missing = await loop.run_in_executor(
            self._read_executor, self._check_missing_services_sync
        )
        if missing and not self._building and not is_shutting_down():
            logger.info(
                "Found unindexed services, triggering rebuild",
                missing=list(missing),
            )
            asyncio.create_task(self.build_full_index())
        return result


# ------------------------------------------------------------------
# Singleton
# ------------------------------------------------------------------

_search_service: Optional[SearchService] = None


def get_search_service() -> SearchService:
    global _search_service
    if _search_service is None:
        db_path = get_app_data_dir() / "search_index.db"
        _search_service = SearchService(db_path)
        # Pre-initialize pykakasi so the first index/search call doesn't
        # pay the multi-second dictionary-load cost on a hot path.
        _search_service._get_kakasi()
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
            _search_service._build_executor.shutdown(wait=False, cancel_futures=True)
            # ProcessPoolExecutor spawns real child processes that survive
            # shutdown(wait=False). Force-terminate them so they don't hold
            # file handles open (which blocks the uninstaller on Windows) --
            # and, for the write barrier, so the build subprocess (which
            # writes search_index.db) is confirmed dead, not just signalled.
            procs = list(
                getattr(_search_service._build_executor, "_processes", {}).values()
            )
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
        except Exception:
            pass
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
