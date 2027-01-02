"""
Blog service for SakaDesk.
Handles blog metadata sync, on-demand content fetching, and caching.

Two-stage sync design (similar to message sync):
- Stage 1: sync_blog_metadata() - Fast metadata indexing
- Stage 2: download_blog_content() - Content + image download with queue
"""

import asyncio
import concurrent.futures
import contextlib
import copy
import errno
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
from collections import OrderedDict
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from typing import (
    Any,
    AsyncIterator,
    Callable,
    Coroutine,
    Dict,
    Iterator,
    List,
    Optional,
    cast,
)
from urllib.parse import urlsplit

import aiofiles
import aiohttp
import structlog

from pysaka import Group
from pysaka.blog import (
    BlogDetailError,
    BlogGoneError,
    BlogListError,
    MAX_PAGES_SAFETY_CAP,
    MemberInfo,
    SkippedPost,
    get_scraper,
)

from backend.services.background_tasks import track_background_task
from backend.services.log_throttle import LogThrottle
from backend.services.passive_media import INLINE_MEDIA_TYPES
from backend.services.path_resolver import get_output_dir
from backend.services.quarantine import set_aside
from backend.services.remote_images import (
    RemoteImageRefused,
    fetch_official_image,
)
from backend.services.safe_paths import (
    UnsafePath,
    blog_date,
    blog_folder,
    blog_folder_name,
    is_safe_id,
    join_within,
    member_folder_name,
    plain_segment,
)
from backend.services.service_utils import (
    get_service_display_name,
    get_service_enum,
    validate_service,
)
from backend.services.shutdown_state import is_shutting_down

logger = structlog.get_logger(__name__)


# =============================================================================
# Limits on what the app asks the groups' sites for
# =============================================================================

STAND_DOWN_STEPS = (timedelta(hours=1), timedelta(hours=6), timedelta(hours=24))
"""No automatic blog request for this long after a 429 or 503: 1st, 2nd, then every time in a row."""

FAILURE_STAND_DOWN = timedelta(hours=1)
"""The same after a run spent its failure budget, or when the stored state cannot be read."""

OFFLINE_STAND_DOWN = timedelta(minutes=5)
"""The same when all those failures were: name not resolved, connection refused, network or host unreachable."""

FAILURES_IN_A_ROW = 5
"""Failures in a row (timeout, connection error, other bad answer) that end a run."""

FAILURES_PER_RUN = 20
"""Failures in total that end a run."""

REQUESTS_AT_ONCE = 10
"""Requests of one run on their way at the same time."""

HISTORY_RETRY_PAUSES = (timedelta(hours=6), timedelta(days=7))
"""Wait before a member's whole list is read again: after the 1st failed read, then every time."""

AUTO_CHECK_PAUSE = timedelta(minutes=30)
"""Least time between two automatic blog checks of a service, however often messages sync."""

INDEX_SAVE_EVERY_MEMBERS = 5
"""While the list of posts is built, the index is saved after every so many
members whose listing has finished, so a stopped run keeps them."""

GONE_RETRY_PAUSES = (timedelta(days=1), timedelta(days=7))
"""Wait before a post whose page answered 404 or 410 is asked for again: 1st, 2nd time."""

GONE_ANSWERS_TO_HIDE = 3
"""Such answers in a row after which a post is hidden and backups leave it alone."""

GONE_REVIEW_PAUSE = timedelta(days=30)
"""Wait before a member whose posts are all hidden is looked at again; also how
long a post stays hidden although her list still names it."""

REVIEW_RETRY_PAUSE = timedelta(days=1)
"""Wait before that look is tried again when her list or her post's page was
refused or unreadable."""

GONE_REVIEWS_PER_RUN = 5
"""Members with only hidden posts one backup looks at (one request each)."""

LIST_CHECK_PAUSE_S = 5.0
"""Seconds before each further request of the one-time check of older posts."""

LIST_CHECK_LOG_EVERY = 50
"""List pages of that check between two progress lines in the log."""

LIST_CHECK_HOLD = timedelta(days=1)
"""Wait before that check goes on after the site asked it to slow down (429 or
503), or after its progress could not be stored."""

LIST_WALK_PAUSES = (timedelta(hours=6), timedelta(hours=24), timedelta(days=7))
"""Wait before a Nogizaka member's list is walked again for a post it did not give:
after the 1st and 2nd walk that was cut or left the post out, then every time. A
walk is one request per list page, up to pysaka's 100. A miss does not raise the
count: after one, the wait is that of the walks counted so far."""

NOGIZAKA_LIST_PAGE = 32
"""Posts pysaka asks for per page of a Nogizaka list."""

POST_MAX_MISSES = 5
"""Walks that went past a post (or to the list's end) without it, before backups leave it alone."""

POST_RETRY_PAUSES = (timedelta(hours=1), timedelta(hours=6), timedelta(hours=24))
"""Wait before a backup asks again for a post whose download failed: 1st, 2nd, then every time in a row."""

PHOTO_RETRY_PAUSE = timedelta(hours=24)
"""Wait before a backup asks again for a photo that failed."""

PHOTO_MAX_TRIES = 5
"""Requests backups make for one photo in all, the first one included."""

PHOTO_REOPEN_PAUSE = timedelta(minutes=10)
"""Opening the same post again asks for its missing photos no sooner than this."""

PHOTO_REPAIR_PARALLEL = 3
"""Photos of an opened post asked for at the same time."""

KNOWN_ROWS_STOP = 100
"""An incremental list read ends after this many stored posts in a row."""

UNDATED_ROWS_STOP = NOGIZAKA_LIST_PAGE
"""An incremental list read ends at a stored post once it gave this many rows
and none of them had a readable date (one page of a Nogizaka list)."""


def _blog_folder(base: Path, member_name: str, blog_id: str, date: str) -> Path:
    """Folder of one cached blog under a service's blogs ``base``.

    ``base / <member name> / <date>_<blog id>``: the member name with
    surrounding whitespace stripped (Windows cannot create a folder ending in a
    space) and ``/`` replaced by ``_``, as archives have always been laid out.
    Raises ``safe_paths.UnsafePath`` (security audit 2026-11-13) with reason
    ``blog_id`` when ``blog_id`` is not ``safe_paths.is_safe_id``, ``date`` when
    ``date`` is not ``safe_paths.is_blog_date`` (8 digits), or ``segment`` when
    either folder name is not a ``safe_paths.plain_segment``: such a value comes
    from a hostile or broken index and would leave the blogs folder. Callers
    that loop over the index skip and count it.

    Loops over many blogs resolve ``base`` once and call this per blog:
    ``get_blogs_base_path`` reads settings.json from disk on every call.
    """
    return blog_folder(base, member_name, blog_id, date)


def _safe_blog_members(service: str, members: object) -> dict[str, str]:
    """The scraped ``{member id: name}`` entries that can name archive folders.

    The id must be ``safe_paths.is_safe_id`` and the name a ``str`` whose
    folder form (``safe_paths.member_folder_name``, as :func:`_blog_folder` builds it)
    is a ``safe_paths.plain_segment``. Others are dropped with one
    ``blog_remote_rejected`` (``kind=member``, ``count``); a value that is not a
    mapping logs ``reason=not_mapping``. Never an id or a name is logged
    (security audit 2026-11-13).
    """
    if not isinstance(members, dict):
        logger.warning(
            "blog_remote_rejected", service=service, kind="member", reason="not_mapping"
        )
        return {}
    safe = {
        mid: name
        for mid, name in members.items()
        if is_safe_id(mid)
        and isinstance(name, str)
        and plain_segment(member_folder_name(name))
    }
    if len(safe) != len(members):
        logger.warning(
            "blog_remote_rejected",
            service=service,
            kind="member",
            count=len(members) - len(safe),
        )
    return safe


# Groups that have blog support. Yodel does not have blogs.
BLOG_SUPPORTED_GROUPS = frozenset(
    {Group.HINATAZAKA46, Group.NOGIZAKA46, Group.SAKURAZAKA46}
)


def _is_blog_supported(service: str) -> bool:
    """Check if a service supports blog operations."""
    try:
        group = get_service_enum(service)
        return group in BLOG_SUPPORTED_GROUPS
    except ValueError:
        return False


def _replace_with_retry(
    src: str, dst: str, *, attempts: int = 5, base_delay: float = 0.1
) -> None:
    """``os.replace`` that retries transient Windows lock errors.

    On Windows ``os.replace`` (MoveFileEx) raises ``PermissionError`` (WinError 5
    access-denied / 32 sharing-violation) when another handle briefly holds the
    destination -- a concurrent reader, an antivirus scan, or the Search indexer.
    These clear within milliseconds, so retry with a short linear backoff rather
    than failing the write (which left blog ``index.json`` unwritten in the wild).
    Re-raises the last error if the lock never clears -- we never silently drop
    the write."""
    for attempt in range(attempts):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(base_delay * (attempt + 1))


def _write_file_atomic(path: Path, data: str | bytes | bytearray) -> None:
    """Write ``data`` to a temp file beside ``path``, then rename it into place.

    Text (``blog.json``, the member list) is flushed to disk before the rename,
    so a power cut cannot leave an empty or zero-filled file under the final
    name; photos are not, to spare one flush each. Blocking
    (:func:`_replace_with_retry` sleeps between tries): run it in a worker
    thread, as ``BlogService._atomic_write`` does.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=str(path.parent), suffix=".tmp")
    try:
        if isinstance(data, (bytes, bytearray)):
            with os.fdopen(fd, "wb") as binary:
                binary.write(data)
        else:
            with os.fdopen(fd, "w", encoding="utf-8") as text:
                text.write(data)
                text.flush()
                os.fsync(text.fileno())
        _replace_with_retry(tmp_path, str(path))
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_path)
        raise


# SD-BE-SVC-05: index.json for one service can be written by two coroutines on
# different event loops (the main uvicorn loop via POST /api/blogs/sync, and the
# BlogBackupManager's dedicated backup thread) — and by an old force-superseded
# run racing its replacement. Each does a full load→mutate→save, so the last
# writer wins and silently drops the other's newly discovered blogs / removed
# flags / stamps. A per-service lock serializes the merge+write; a threading.Lock
# (not asyncio.Lock) is required because the writers live on different loops.
_INDEX_WRITE_LOCKS: dict[str, threading.Lock] = {}
_INDEX_WRITE_LOCKS_GUARD = threading.Lock()


def _index_write_lock(service: str) -> threading.Lock:
    with _INDEX_WRITE_LOCKS_GUARD:
        lock = _INDEX_WRITE_LOCKS.get(service)
        if lock is None:
            lock = threading.Lock()
            _INDEX_WRITE_LOCKS[service] = lock
        return lock


def _newer_stamp(a: Optional[str], b: Optional[str]) -> Optional[str]:
    """Return the later of two ISO timestamp strings (either may be None)."""
    if a is None:
        return b
    if b is None:
        return a
    return a if a >= b else b


def _parse_published(value: object) -> Optional[datetime]:
    """A stored ``published_at`` as an aware datetime (naive = UTC).

    ``None`` when ``value`` is not a ``str`` or does not parse as ISO 8601
    (pysaka yields ``None`` for a date it cannot read, PY-MGR-04).
    """
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _published_key(value: object) -> datetime:
    """Sort key for a row :func:`_readable_blogs` returned (always parses)."""
    return _parse_published(value) or datetime.min.replace(tzinfo=timezone.utc)


def _text(value: object) -> str:
    """``value`` when it is a ``str``, else ``""`` (a title or URL the scraper left out)."""
    return value if isinstance(value, str) else ""


def _thumbnail(value: object) -> Optional[str]:
    """``value`` when it is a non-empty ``str``, else ``None``."""
    return value if isinstance(value, str) and value else None


def _is_within(stamp: object, pause: timedelta, now: datetime) -> bool:
    """Whether ``stamp`` (ISO text) lies less than ``pause`` before ``now``.

    A missing, unreadable or future stamp (a clock set back) is not.
    """
    then = _parse_published(stamp)
    return then is not None and timedelta(0) <= now - then < pause


CURSOR_SKEW = timedelta(days=1)
"""How far past now a stored date may lie and still move the incremental cursor."""


def _incremental_cursor(rows: object, now: datetime) -> tuple[Optional[datetime], int]:
    """The incremental cursor of a member's stored rows, and how many were ignored.

    The newest :func:`_parse_published` date that is not later than
    ``now + CURSOR_SKEW`` (security audit 2026-11-13: one future-dated post
    made pysaka stop at the first real entry forever). ``None`` when no row
    qualifies; pagination then runs to the incremental page cap.
    """
    items = rows if isinstance(rows, list) else []
    limit = now + CURSOR_SKEW
    dates = [
        d
        for b in items
        if isinstance(b, dict)
        and (d := _parse_published(b.get("published_at"))) is not None
        and d <= limit
    ]
    return (max(dates) if dates else None), len(items) - len(dates)


PENDING_DATES_MAX = 50
"""Most posts a member keeps waiting for a date (the oldest are dropped first)."""

PENDING_RETRIES_PER_SYNC = 10
"""Most pending posts whose detail page is fetched again per member and sync."""

PENDING_MAX_ATTEMPTS = 5
"""Detail fetches a pending post gets before it is given up."""

PENDING_MAX_AGE = timedelta(days=30)
"""How long a post may wait for a date before it is given up."""


def _clean_pending(raw: object, now: datetime) -> tuple[list[dict], dict[str, int]]:
    """A member's ``pending_dates`` list as usable entries, and the drop counts.

    A post skipped for an unknown date is older than the cursor once a newer
    post is stored, so the list pages never yield it again; its id is kept
    here (``id``, ``first_seen``, ``attempts`` and the list page's ``title``,
    ``url``, ``thumbnail``) and its detail page is asked again on later syncs.
    Entries whose id is not ``safe_paths.is_safe_id`` or whose ``first_seen``
    does not parse count as ``invalid`` (a repeated id is merged silently);
    entries older than ``PENDING_MAX_AGE`` count as ``expired``.
    """
    if not isinstance(raw, list):
        return [], {}
    kept: list[dict] = []
    seen: set[str] = set()
    dropped: dict[str, int] = {}
    for item in raw:
        first_seen = (
            _parse_published(item.get("first_seen")) if isinstance(item, dict) else None
        )
        if (
            not isinstance(item, dict)
            or not is_safe_id(item.get("id"))
            or first_seen is None
        ):
            dropped["invalid"] = dropped.get("invalid", 0) + 1
            continue
        if item["id"] in seen:
            continue
        seen.add(item["id"])
        if now - first_seen > PENDING_MAX_AGE:
            dropped["expired"] = dropped.get("expired", 0) + 1
            continue
        attempts = item.get("attempts")
        kept.append(
            {
                "id": item["id"],
                "first_seen": item["first_seen"],
                "attempts": attempts
                if isinstance(attempts, int) and not isinstance(attempts, bool)
                else 0,
                "title": _text(item.get("title")),
                "url": _text(item.get("url")),
                "thumbnail": _thumbnail(item.get("thumbnail")),
            }
        )
    return kept, dropped


_row_skip_logs = LogThrottle(limit=5, window_s=3600.0)
"""Budget for ``blog_rows_skipped``: the readers run on every Blogs-view poll."""

_image_refusal_logs = LogThrottle(limit=20, window_s=60.0)
"""Budget for ``blog_image_refused``: one blog can hold dozens of off-list images."""


def _readable_blogs(service: str, where: str, blogs: object) -> list[dict]:
    """The index rows a reader can use (security audit 2026-11-13).

    A row is a ``dict`` with a ``str`` id and a ``published_at`` that
    :func:`_parse_published` reads. Rows written before the fix may hold
    ``published_at: null``; they are left out of every list, count and
    download queue, so one bad row cannot break a whole group. (An unsafe id
    is still refused where a folder is built: ``_blog_folder``.) Logs
    ``blog_rows_skipped`` (``service``, ``where``, ``count``) through a
    throttle.
    """
    if not isinstance(blogs, list):
        return []
    rows = [
        b
        for b in blogs
        if isinstance(b, dict)
        and isinstance(b.get("id"), str)
        and _parse_published(b.get("published_at")) is not None
    ]
    if len(rows) != len(blogs):
        _row_skip_logs.log(
            logger.warning,
            "blog_rows_skipped",
            service=service,
            where=where,
            count=len(blogs) - len(rows),
        )
    return rows


_BLOG_IMAGE_EXTS = frozenset(
    ext
    for ext, media_type in INLINE_MEDIA_TYPES.items()
    if media_type.startswith("image/")
)
"""Extensions a downloaded blog image keeps; any other URL suffix is stored as ``.jpg``.

Derived from ``INLINE_MEDIA_TYPES`` (the picture entries), so the set is not duplicated."""


def _blog_image_ext(img_url: str) -> str:
    """The file extension of a downloaded blog image (security audit 2026-11-13).

    Remote blog HTML chooses the image URL and the archive serves files by
    extension, so only a picture extension (``_BLOG_IMAGE_EXTS``, compared in
    lower case on the URL path) is kept. Anything else (``.html``, ``.svg``,
    none) becomes ``.jpg`` and logs ``blog_image_ext_defaulted`` with
    ``reason`` ``not_image`` or ``no_suffix`` (never the URL). The bytes are
    stored unchanged: a body that is not a picture then simply fails to show.
    """
    try:
        suffix = PurePosixPath(urlsplit(img_url).path).suffix.lower()
    except ValueError:
        suffix = ""
    if suffix in _BLOG_IMAGE_EXTS:
        return suffix
    logger.info(
        "blog_image_ext_defaulted", reason="not_image" if suffix else "no_suffix"
    )
    return ".jpg"


_THUMBNAIL_EXTS: tuple[str, ...] = (".jpg", ".png", ".webp")
"""The extensions a member thumbnail is saved under, in the order the reader looks."""

_THUMBNAIL_EXT_BY_TYPE = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/pjpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}
"""Content-Type → the extension a member thumbnail is saved under (``get_member_thumbnail_path`` looks for exactly these)."""

_THUMBNAIL_EXT_BY_SUFFIX = {
    ".jpg": ".jpg",
    ".jpeg": ".jpg",
    ".png": ".png",
    ".webp": ".webp",
}
"""A picture suffix of the thumbnail URL → the extension it is saved under."""


def _thumbnail_ext(content_type: str, url: str) -> str:
    """The extension a downloaded member thumbnail is saved under (security audit 2026-11-13).

    From the response's ``Content-Type`` (``_THUMBNAIL_EXT_BY_TYPE``), else
    the URL path's suffix when it is a picture one (lower case), else ``.jpg``
    with ``member_thumbnail_ext_defaulted`` (``reason`` ``not_image`` or
    ``no_suffix``; never the URL). The remote side never chooses any other
    extension, so a thumbnail is only ever served as a picture; bytes that
    are not one simply fail to show.
    """
    media_type = content_type.split(";", 1)[0].strip().lower()
    ext = _THUMBNAIL_EXT_BY_TYPE.get(media_type)
    if ext is not None:
        return ext
    try:
        suffix = PurePosixPath(urlsplit(url).path).suffix.lower()
    except ValueError:
        suffix = ""
    ext = _THUMBNAIL_EXT_BY_SUFFIX.get(suffix)
    if ext is not None:
        return ext
    logger.info(
        "member_thumbnail_ext_defaulted",
        reason="not_image" if suffix else "no_suffix",
    )
    return ".jpg"


LIST_CHECK_KEY = "list_check"
"""Member key: the one-time look for older posts an earlier version never listed.

``{"done": true}``, or ``page`` (the next list page to read) with ``first`` (the
first id of the page before), and after a page that failed or gave nothing
``failures``, ``tried_at`` and ``end`` (the page the list seemed to end at)."""

LIST_CHECK_AFTER_KEY = "list_check_after"
"""``index.json`` key: the one-time check sends nothing before this ISO time."""

RESTORED_ID_PREFIX = "restored-"
"""Starts the stand-in id of a member rebuilt from disk whose real id is not known."""


# Two keys of a post's row, absent (as False) on most:
# - ``date_only``: true while only the day is known, as Sakurazaka's list gives
#   it. ``published_at`` is then 00:00 +09:00 of that day, so its first ten
#   characters are the day in Japan.
# - ``details_due``: true while the row has only what a list gave; the post's
#   page, or its stored ``blog.json``, may add the time, title and photo.


def _count(value: object) -> int:
    """A stored counter: ``value`` when it is a positive ``int``, else 0."""
    if isinstance(value, int) and not isinstance(value, bool):
        return max(value, 0)
    return 0


def _merge_blog_row(existing: dict, incoming: dict) -> dict:
    """One post known to both writers; incoming wins for shared keys.

    What the site said about it (``removed``, ``gone_count``) is that of the
    later answer (``gone_at``). Without such a time, a removal seen by either
    writer sticks. A row that only a list gave (``details_due``) never replaces
    the title, date or photo of a full one, whichever came first.
    """
    merged = {**existing, **incoming}
    listed = existing.get("details_due") is True
    if (
        listed is not (incoming.get("details_due") is True)
        and "published_at" in existing
        and "published_at" in incoming
    ):
        full = incoming if listed else existing
        merged.update({k: full[k] for k in ("title", "published_at") if k in full})
        merged["thumbnail"] = full.get("thumbnail")
        merged["date_only"] = full.get("date_only") is True
        merged["details_due"] = False
    if not merged.get("thumbnail"):
        photo = existing.get("thumbnail") or incoming.get("thumbnail")
        if photo:
            merged["thumbnail"] = photo
    old, new = existing.get("gone_at"), incoming.get("gone_at")
    if old != new:
        later = existing if _newer_stamp(old, new) == old else incoming
        for key in ("removed", "gone_count", "gone_at"):
            merged.pop(key, None)
            if key in later:
                merged[key] = later[key]
    elif existing.get("removed") or incoming.get("removed"):
        merged["removed"] = True
    return merged


def _merge_member(cur_m: dict, inc_m: dict) -> dict:
    """One member's rows of two writers (see :func:`_merge_blog_index`)."""
    # Prefer incoming's scalar fields (name etc.), fall back to current.
    out_m: dict = {**cur_m, **inc_m}
    cur_try, inc_try = cur_m.get("history_tried_at"), inc_m.get("history_tried_at")
    if cur_try is not None and cur_try != inc_try:
        if _newer_stamp(cur_try, inc_try) == cur_try:
            out_m.update({k: v for k, v in cur_m.items() if k.startswith("history_")})

    # Union blogs by id, incoming version winning for shared ids.
    by_id: dict[str, dict] = {}
    for blog in cur_m.get("blogs", []) or []:
        by_id[blog["id"]] = blog
    for blog in inc_m.get("blogs", []) or []:
        existing = by_id.get(blog["id"])
        by_id[blog["id"]] = (
            blog if existing is None else _merge_blog_row(existing, blog)
        )
    out_m["blogs"] = list(by_id.values())

    # A post that got its date (stored in either snapshot) stops waiting.
    pending = out_m.get("pending_dates")
    if isinstance(pending, list):
        out_m["pending_dates"] = [
            p for p in pending if not (isinstance(p, dict) and p.get("id") in by_id)
        ]

    # The later verdict on the whole member; without a time either one sticks.
    cur_at, inc_at = cur_m.get("blogs_removed_at"), inc_m.get("blogs_removed_at")
    if cur_at != inc_at:
        later = cur_m if _newer_stamp(cur_at, inc_at) == cur_at else inc_m
        out_m["blogs_removed"] = later.get("blogs_removed") is True
        out_m["blogs_removed_at"] = later["blogs_removed_at"]
    elif cur_m.get("blogs_removed") or inc_m.get("blogs_removed"):
        out_m["blogs_removed"] = True

    # The list check that got further: a long sync must not turn it back.
    checks = [
        c
        for c in (inc_m.get(LIST_CHECK_KEY), cur_m.get(LIST_CHECK_KEY))
        if isinstance(c, dict)
    ]
    if checks:
        out_m[LIST_CHECK_KEY] = max(
            checks,
            key=lambda c: (
                c.get("done") is True,
                _count(c.get("page")),
                _text(c.get("tried_at")),
            ),
        )
    return out_m


def _fold_restored(members: dict) -> None:
    """Move rows under a stand-in id (``RESTORED_ID_PREFIX``) into the row of the
    member of the same name, once she has one. Changes ``members``."""
    stand_ins = [mid for mid in members if mid.startswith(RESTORED_ID_PREFIX)]
    if not stand_ins:
        return
    own = {
        member_folder_name(row.get("name")): mid
        for mid, row in members.items()
        if mid not in stand_ins
    }
    for mid in stand_ins:
        target = own.get(member_folder_name(members[mid].get("name")))
        if target is not None:
            members[target] = _merge_member(members.pop(mid), members[target])


def _merge_blog_index(current: dict, incoming: dict) -> dict:
    """Merge ``incoming`` (a writer's mutated snapshot) onto the latest on-disk
    ``current`` so a concurrent writer's changes are not lost.

    Union of members and of each member's blogs (keyed by id, incoming wins for
    a shared id); ``removed`` / ``blogs_removed`` are those of the later answer
    of the site, and without its time a removal seen by either writer sticks;
    ``last_sync`` / ``last_download`` / ``last_auto_check`` /
    ``list_check_after`` take the later stamp. ``last_run_finished`` is the
    incoming one, or the current one when ``incoming`` has none. The stand-down
    is the one on disk (only ``_store_stand_down`` writes it), a member's
    ``history_*`` values are those of the later try and her ``list_check`` is
    the one that got further.
    Add-only for members/blogs — a merge never deletes an entry the other
    writer still has; a row under a stand-in id moves to its member's own row
    (:func:`_fold_restored`).
    """
    merged: dict = {"members": {}}
    cur_members = current.get("members", {}) or {}
    inc_members = incoming.get("members", {}) or {}

    for member_id in set(cur_members) | set(inc_members):
        merged["members"][member_id] = _merge_member(
            cur_members.get(member_id, {}), inc_members.get(member_id, {})
        )
    _fold_restored(merged["members"])

    for key in (AUTO_CHECK_KEY, LIST_CHECK_AFTER_KEY):
        stamp = _newer_stamp(current.get(key), incoming.get(key))
        if stamp is not None:
            merged[key] = stamp
    merged["last_sync"] = _newer_stamp(
        current.get("last_sync"), incoming.get("last_sync")
    )
    merged["last_download"] = _newer_stamp(
        current.get("last_download"), incoming.get("last_download")
    )
    finished = incoming.get(RUN_FINISHED_KEY, current.get(RUN_FINISHED_KEY))
    if finished is not None:
        merged[RUN_FINISHED_KEY] = finished
    stand_down = current.get(STAND_DOWN_KEY, incoming.get(STAND_DOWN_KEY))
    if stand_down is not None:
        merged[STAND_DOWN_KEY] = stand_down
    return merged


# =============================================================================
# Index files (index.json, and its copy set aside while the cache is cleared)
# =============================================================================


INDEX_KIND = "blog_index"
"""The ``quarantine`` kind of a damaged index."""

AUTO_CHECK_KEY = "last_auto_check"
"""``index.json`` key: when the last automatic check of the service began (ISO time)."""

RUN_FINISHED_KEY = "last_run_finished"
"""``index.json`` key: ``False`` from the start of a listing run until it ends
without raising, being cancelled or standing down."""


def _index_stash_path(index_path: Path) -> Path:
    """Where ``clear_cache`` keeps the index while it deletes the blogs folder."""
    folder = index_path.parent
    return folder.parent / f".{folder.name}_index_keep.json"


def _parse_index(path: Path) -> dict:
    """One index file (raises ``ValueError`` when it is not a JSON object)."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("index is not an object")
    return data


def _empty_index() -> dict:
    return {"members": {}, "last_sync": None, "last_download": None}


def _parse_index_patiently(
    path: Path, *, attempts: int = 5, base_delay: float = 0.1
) -> dict:
    """:func:`_parse_index`, tried again while another program holds the file.

    Raises the ``OSError`` when that lasts longer than about a second. Blocking.
    """
    for attempt in range(attempts - 1):
        try:
            return _parse_index(path)
        except (FileNotFoundError, NotADirectoryError):
            raise
        except OSError:
            time.sleep(base_delay * (attempt + 1))
    return _parse_index(path)


def _read_index_files(index_path: Path) -> Optional[dict]:
    """The stored index, or ``None`` when there is none. Blocking.

    While the cache is being cleared, or after that was cut off, the index is
    found under :func:`_index_stash_path`.
    """
    stash = _index_stash_path(index_path)
    for path in (index_path, stash, index_path):  # it may move back meanwhile
        try:
            return _parse_index_patiently(path)
        except (FileNotFoundError, NotADirectoryError):
            continue
    return None


def _write_index_file(index_path: Path, index: dict) -> None:
    """Replace ``index.json`` atomically, flushed to disk before the rename so a
    power cut cannot leave a damaged one. Hold the write lock. Blocking."""
    index_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=str(index_path.parent), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(index, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        _replace_with_retry(tmp_path, str(index_path))
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_path)
        raise


def _restore_stranded_index(service: str, index_path: Path) -> None:
    """Put back the index a crash while clearing left set aside. Blocking.

    Hold the write lock: a clear in progress holds it, so its copy is never
    taken for a stranded one. An index written since then is merged onto the
    copy. A file that cannot be parsed is set aside (``quarantine``) and gives
    way to the other one; without another one it is left to
    :func:`_recover_index`.
    """
    stash = _index_stash_path(index_path)
    if not stash.exists():
        return
    try:
        old = _parse_index(stash)
    except ValueError:
        if index_path.exists():
            set_aside(stash, kind=INDEX_KIND)
        return
    merged = False
    try:
        since = _parse_index(index_path)
    except FileNotFoundError:
        pass
    except ValueError:
        if set_aside(index_path, kind=INDEX_KIND) is None:
            return  # it must not be written over
    else:
        _write_index_file(index_path, _merge_blog_index(old, since))
        merged = True
    if merged:
        stash.unlink()
    else:
        index_path.parent.mkdir(parents=True, exist_ok=True)
        _replace_with_retry(str(stash), str(index_path))
    logger.warning("blog_index_restored", service=service, merged=merged)


def _try_restore_index(service: str, index_path: Path) -> None:
    """:func:`_restore_stranded_index`, tried again next time when it fails."""
    try:
        _restore_stranded_index(service, index_path)
    except Exception as e:
        logger.warning(
            "blog_index_restore_failed", service=service, error_type=type(e).__name__
        )


INDEX_MEMO_MAX = 4
"""Parsed indexes kept at most (one per group with blogs, and one to spare)."""

# index path -> (stamp of the file, the parsed index); never changed in place
_index_memo: "OrderedDict[str, tuple[tuple[int, int, int], dict]]" = OrderedDict()
_index_memo_lock = threading.Lock()


def _forget_index(index_path: Path) -> None:
    with _index_memo_lock:
        _index_memo.pop(str(index_path), None)


# index path -> the index of this run, while an unreadable file that could not be
# moved is in its place (or its successor could not be written)
_memory_indexes: dict[str, dict] = {}


def _post_from_disk(
    base: Path, member_folder: str, folder: Path
) -> Optional[tuple[str, dict]]:
    """``(member name, index row)`` of one stored post, or ``None`` when its
    ``blog.json`` does not say what the index needs. Blocking.

    Raises ``FileNotFoundError`` / ``NotADirectoryError`` when it is not a post.
    """
    content = _read_blog_json(folder / "blog.json")
    meta = content.get("meta")
    if not isinstance(meta, dict):
        return None
    name, blog_id, date = (
        meta.get("member_name"),
        meta.get("id"),
        meta.get("published_at"),
    )
    if not isinstance(name, str) or member_folder_name(name) != member_folder:
        return None
    if not isinstance(blog_id, str) or _parse_published(date) is None:
        return None
    try:
        if _blog_folder(base, name, blog_id, blog_date(date)) != folder:
            return None
    except UnsafePath:
        return None
    first = next(iter(_image_slots(content)), None)
    day_only = {"date_only": True} if meta.get("date_only") is True else {}
    return name, {
        **day_only,
        "id": blog_id,
        "title": _text(meta.get("title")),
        "published_at": date,
        "url": _text(meta.get("url")),
        "thumbnail": _thumbnail(first.get("original_url"))
        if isinstance(first, dict)
        else None,
    }


def _index_from_disk(service: str, base: Path) -> dict:
    """A new index of the posts stored under ``base``. Blocking.

    A stored post names its member but not her id: that comes from the saved
    member list. A member who is not in it (one who has left) gets a stand-in id
    (``RESTORED_ID_PREFIX``). Every row is marked ``history_incomplete``, as posts
    that were listed but not stored are missing; the next sync reads the list.
    """
    ids: dict[str, str] = {}
    try:
        saved = json.loads(
            (base / "member_thumbnails" / "members_cache.json").read_text(
                encoding="utf-8"
            )
        )
        for member in saved["members"]:
            if is_safe_id(member["id"]):
                ids[member_folder_name(member["name"])] = member["id"]
    except (OSError, ValueError, KeyError, TypeError) as e:
        logger.info(
            "blog_index_rebuild_without_ids",
            service=service,
            error_type=type(e).__name__,
        )
    members: dict[str, dict] = {}
    posts = skipped = 0
    try:
        folders = sorted(p for p in base.iterdir() if p.is_dir())
    except OSError:
        folders = []
    for member_folder in folders:
        try:
            entries = sorted(member_folder.iterdir())
        except OSError:
            skipped += 1
            continue
        for entry in entries:
            try:
                found = _post_from_disk(base, member_folder.name, entry)
            except (FileNotFoundError, NotADirectoryError):
                continue  # a file, or a folder without a post
            except (OSError, ValueError):
                found = None
            if found is None:
                skipped += 1
                continue
            name, row = found
            digest = hashlib.sha256(member_folder.name.encode("utf-8")).hexdigest()
            member_id = ids.get(
                member_folder.name, f"{RESTORED_ID_PREFIX}{digest[:16]}"
            )
            member = members.setdefault(
                member_id, {"name": name, "blogs": [], "history_incomplete": True}
            )
            member["blogs"].append(row)
            posts += 1
    logger.warning(
        "blog_index_rebuilt",
        service=service,
        members=len(members),
        posts=posts,
        skipped=skipped,
    )
    return {**_empty_index(), "members": members}


def _recover_index(service: str, index_path: Path) -> dict:
    """The index to go on with when the stored one cannot be parsed. Blocking.

    Hold the write lock. The damaged file is set aside (``quarantine``), never
    written over, and a new index is made from the posts on disk. The lost file
    may have held a stand-down, so the service rests for ``FAILURE_STAND_DOWN``
    unless its state is known. When the damaged file cannot be moved, the new
    index lives in memory until the app ends.
    """
    with _index_memo_lock:
        kept = _memory_indexes.get(str(index_path))
    if kept is not None:
        return kept  # another caller was first
    stash = _index_stash_path(index_path)
    index: Optional[dict] = None
    moved = True
    for path in (index_path, stash):
        try:
            index = _parse_index_patiently(path)
        except (FileNotFoundError, NotADirectoryError):
            continue
        except ValueError:
            if set_aside(path, kind=INDEX_KIND) is None:
                moved = False
            continue
        if path == index_path:
            return index  # another caller was first
        break
    if index is None:
        index = _index_from_disk(service, index_path.parent)
        rest = _state_unreadable(service, str(index_path), "ValueError")
        index[STAND_DOWN_KEY] = rest.stored()
    if moved:
        try:
            _write_index_file(index_path, index)
        except OSError as e:
            logger.warning(
                "blog_index_rebuild_not_stored",
                service=service,
                error_type=type(e).__name__,
            )
            moved = False
    if not moved:
        with _index_memo_lock:
            _memory_indexes[str(index_path)] = index
        logger.warning("blog_index_kept_in_memory", service=service)
    _forget_index(index_path)
    return index


def _current_index(service: str, index_path: Path) -> Optional[dict]:
    """The index a writer builds on, or ``None`` when there is none. Blocking.

    Hold the write lock. A damaged file is replaced first
    (:func:`_recover_index`); one that cannot be opened raises its ``OSError``,
    and the caller must not write.
    """
    with _index_memo_lock:
        kept = _memory_indexes.get(str(index_path))
    if kept is not None:
        return kept
    try:
        return _parse_index_patiently(index_path)
    except (FileNotFoundError, NotADirectoryError):
        return None
    except ValueError:
        return _recover_index(service, index_path)


def _store_index(service: str, index_path: Path, index: dict) -> None:
    """Write ``index``, or keep it in memory while an unreadable file that could
    not be moved is in the way. Hold the write lock. Blocking."""
    key = str(index_path)
    with _index_memo_lock:
        in_memory = key in _memory_indexes
        if in_memory and index_path.exists():
            _memory_indexes[key] = index
            return
    _write_index_file(index_path, index)
    with _index_memo_lock:
        _memory_indexes.pop(key, None)
    _forget_index(index_path)


def _set_index_value(
    service: str, index_path: Path, name: str, value: Callable[[], Any]
) -> None:
    """Store one top-level value; ``value`` is called under the write lock. Blocking.

    Raises ``OSError`` when the index cannot be read or written.
    """
    with _index_write_lock(service):
        _try_restore_index(service, index_path)
        index = _current_index(service, index_path) or _empty_index()
        _store_index(service, index_path, {**index, name: value()})


def _mark_listing(service: str, index_path: Path, finished: bool) -> None:
    """Store ``RUN_FINISHED_KEY`` in the index, if there is one. Blocking.

    Without an index nothing is written: there is nothing that could hold a
    check back, and the run's own saves carry the value.
    """
    try:
        with _index_write_lock(service):
            _try_restore_index(service, index_path)
            current = _current_index(service, index_path)
            if current is None:
                logger.debug(
                    "blog_listing_mark_skipped", service=service, reason="no_index"
                )
                return
            marked = {**current, RUN_FINISHED_KEY: finished}
            _store_index(service, index_path, marked)
    except OSError as e:
        logger.warning(
            "blog_listing_mark_failed", service=service, error_type=type(e).__name__
        )


def _load_index_shared(service: str, index_path: Path) -> Optional[dict]:
    """The parsed index, parsed again only when the file changed. Blocking.

    Every caller gets the same object: read it, never change it. A damaged file
    is replaced by an index of the posts on disk (:func:`_recover_index`).
    """
    with _index_memo_lock:
        kept = _memory_indexes.get(str(index_path))
    if kept is not None:
        return kept
    try:
        return _load_stored_index(service, index_path)
    except ValueError:
        with _index_write_lock(service):
            return _recover_index(service, index_path)


def _load_stored_index(service: str, index_path: Path) -> Optional[dict]:
    """:func:`_load_index_shared` without the repair: raises ``ValueError`` for a
    damaged file. Blocking."""
    if _index_stash_path(index_path).exists():
        lock = _index_write_lock(service)
        if lock.acquire(blocking=False):  # held: a clear is running, not a crash
            try:
                _try_restore_index(service, index_path)
            finally:
                lock.release()
    try:
        found = index_path.stat()
    except (FileNotFoundError, NotADirectoryError):
        return _read_index_files(index_path)
    stamp = (found.st_mtime_ns, found.st_size, found.st_ino)
    key = str(index_path)
    with _index_memo_lock:
        hit = _index_memo.get(key)
        if hit is not None and hit[0] == stamp:
            _index_memo.move_to_end(key)
            return hit[1]
    index = _read_index_files(index_path)
    if index is not None:
        with _index_memo_lock:
            _index_memo[key] = (stamp, index)
            _index_memo.move_to_end(key)
            while len(_index_memo) > INDEX_MEMO_MAX:
                _index_memo.popitem(last=False)
    return index


def _find_blog(
    service: str, where: str, index: dict, blog_id: str
) -> Optional[tuple[str, dict, dict]]:
    """``(member id, member row, blog row)`` of a readable post, or ``None``.

    Only the row that matches is checked (:func:`_readable_blogs`), so no date
    of any other post is parsed.
    """
    for member_id, member in index.get("members", {}).items():
        blogs = member.get("blogs", [])
        for blog in blogs if isinstance(blogs, list) else []:
            if isinstance(blog, dict) and blog.get("id") == blog_id:
                if _readable_blogs(service, where, [blog]):
                    return member_id, member, blog
    return None


# =============================================================================
# The gate: every request to a group's blog site passes here
# =============================================================================
#
# A run (a feed visit's sync, a backup with both stages, the member list, an
# opened post) owns one ``_BlogRun`` and gives the scraper and the photo
# downloads its session (``_BlogRun.session``) in place of aiohttp's. So one
# place sees each request and each answer, also those the scrapers pass over
# in silence, and one place decides whether the next request may leave.

STAND_DOWN_KEY = "stand_down"
"""``index.json`` key: ``{"until": ISO time or null, "consecutive": int}``, and
``"kind"`` (``_STAND_DOWN_KINDS``) while ``until`` is set."""

_STAND_DOWN_KINDS = frozenset({"busy", "errors", "offline"})
"""Why a service rests: 429 or 503, other failures (not always the site's: also a
lost or locked index, or files that could not be stored), no server reached."""


class _RequestsEnded(Exception):
    """The run may ask the site for nothing more; this request was not sent."""


class _ListCut(Exception):
    """A request of a list read failed although the scraper ended the list normally."""


def _failure_codes(error: BaseException) -> dict[str, Any]:
    """What the log says about ``error``: its type, and pysaka's ``reason`` and HTTP
    status when it has them. Never its text."""
    codes: dict[str, Any] = {"error_type": type(error).__name__}
    if isinstance(error, (BlogListError, BlogDetailError)):
        codes.update(reason=error.reason, status=error.status_code)
    return codes


@dataclass(frozen=True)
class _StandDown:
    """Until when a service gets no automatic request, how many came in a row, and
    why (``_STAND_DOWN_KINDS``; ``None`` when an earlier version stored it)."""

    until: Optional[datetime] = None
    consecutive: int = 0
    kind: Optional[str] = None

    def active(self) -> bool:
        return self.until is not None and self.until > datetime.now(timezone.utc)

    def cut(self) -> "_StandDown":
        """This one, ending no later than the longest step from now: one set
        while the clock was ahead must not hold for as long as that."""
        longest = datetime.now(timezone.utc) + STAND_DOWN_STEPS[-1]
        if self.until is None or self.until <= longest:
            return self
        return _StandDown(longest, self.consecutive, self.kind)

    def stored(self) -> dict:
        """Its form in ``index.json`` (``STAND_DOWN_KEY``)."""
        row: dict[str, Any] = {
            "until": self.until.isoformat() if self.until else None,
            "consecutive": self.consecutive,
        }
        if self.until and self.kind:
            row["kind"] = self.kind
        return row


# index path -> its service's stand-down, once read; what holds in this process
_stand_downs: dict[str, _StandDown] = {}
_stand_down_lock = threading.Lock()
# The entries of ``_stand_downs`` assumed because the index could not be opened.
_guessed_stand_downs: dict[str, _StandDown] = {}


def _parse_stand_down(raw: object) -> _StandDown:
    """The stored value (raises ``ValueError`` when it is not one)."""
    if raw is None:
        return _StandDown()
    if not isinstance(raw, dict):
        raise ValueError("stand-down is not an object")
    count = raw.get("consecutive")
    if not isinstance(count, int) or count < 0:
        raise ValueError("stand-down has no count")
    if raw.get("until") is None:
        return _StandDown(None, count)
    until = _parse_published(raw["until"])
    if until is None:
        raise ValueError("stand-down has no time")
    kind = raw.get("kind")
    known = isinstance(kind, str) and kind in _STAND_DOWN_KINDS
    return _StandDown(until, count, kind if known else None)


def _state_unreadable(service: str, key: str, error_type: str) -> _StandDown:
    """Stand a service of unknown state down for ``FAILURE_STAND_DOWN``: its lost
    state may have been a stand-down. A state known by now is kept."""
    fresh = _StandDown(datetime.now(timezone.utc) + FAILURE_STAND_DOWN, 0, "errors")
    with _stand_down_lock:
        state = _stand_downs.setdefault(key, fresh)
    if state is fresh:
        logger.warning(
            "blog_stand_down_started",
            service=service,
            reason="state_unreadable",
            error_type=error_type,
            hours=_hours(FAILURE_STAND_DOWN),
            consecutive=0,
        )
    return state


def _read_stand_down(service: str, index_path: Path) -> None:
    """Take a service's stored stand-down into ``_stand_downs``, once. Blocking.

    An index that cannot be read, or whose damaged file is replaced here,
    stands the service down (:func:`_state_unreadable`); one that could not be
    opened is read again the next time, and what it holds then counts. One that
    had to be cut is stored again, or every start of the app would begin it anew.
    """
    key = str(index_path)
    with _stand_down_lock:
        known = _stand_downs.get(key)
        if known is not None and known is not _guessed_stand_downs.get(key):
            return
    try:
        index = _load_index_shared(service, index_path) or {}
        stored = _parse_stand_down(index.get(STAND_DOWN_KEY))
    except Exception as e:
        guess = _state_unreadable(service, key, type(e).__name__)
        if known is None and isinstance(e, OSError):
            with _stand_down_lock:
                _guessed_stand_downs[key] = guess
        return
    state = stored.cut()
    with _stand_down_lock:
        guessed = _guessed_stand_downs.pop(key, None)
        if key in _stand_downs and _stand_downs[key] is not guessed:
            return
        _stand_downs[key] = state
    if state is not stored:
        logger.info("blog_stand_down_cut", service=service)
        _store_stand_down(service, index_path)


def _store_stand_down(service: str, index_path: Path) -> None:
    """Write the service's present stand-down into ``index.json``. Blocking.

    An index that cannot be opened or written is left as it is; the stand-down
    then holds until the app ends.
    """

    def present() -> dict:
        with _stand_down_lock:
            return _stand_downs[str(index_path)].stored()

    try:
        _set_index_value(service, index_path, STAND_DOWN_KEY, present)
    except OSError as e:
        logger.warning(
            "blog_stand_down_not_stored", service=service, error_type=type(e).__name__
        )


async def resting_state(service: str) -> dict[str, Optional[str]]:
    """Whether the service's blog site is left alone just now, for the blog page.

    ``resting_until`` (UTC, ISO 8601) and ``resting_kind`` (``busy``, ``errors``
    or ``offline``); both ``None`` when it is not. Asks no site for anything.
    """
    index_path = BlogService().get_blog_index_path(service)
    await asyncio.to_thread(_read_stand_down, service, index_path)
    with _stand_down_lock:
        state = _stand_downs[str(index_path)].cut()
    if state.until is None or not state.active():
        return {"resting_until": None, "resting_kind": None}
    return {
        "resting_until": state.until.astimezone(timezone.utc).isoformat(),
        "resting_kind": state.kind or "errors",
    }


# index path -> when the last automatic check began (ISO time), in this process
_auto_checks: dict[str, str] = {}


def _checked_recently(service: str, index_path: Path) -> bool:
    """Whether an automatic check began less than ``AUTO_CHECK_PAUSE`` ago. Blocking.

    ``False`` all the same when the last listing run did not finish.
    """
    stamps: list[object] = [_auto_checks.get(str(index_path))]
    finished = None
    try:
        index = _load_index_shared(service, index_path) or {}
        stamps.append(index.get(AUTO_CHECK_KEY))
        finished = index.get(RUN_FINISHED_KEY)
    except OSError as e:
        logger.info(
            "blog_check_time_unreadable", service=service, error_type=type(e).__name__
        )
    now = datetime.now(timezone.utc)
    held = any(_is_within(stamp, AUTO_CHECK_PAUSE, now) for stamp in stamps)
    if held and finished is False:
        logger.info("blog_check_not_held", service=service, reason="unfinished_run")
        return False
    return held


def _note_auto_check(service: str, index_path: Path) -> bool:
    """Remember that an automatic check begins now, also over a restart. Blocking.

    ``False`` when the index cannot be written: what the check would read could
    not be stored either.
    """
    now = datetime.now(timezone.utc).isoformat()
    _auto_checks[str(index_path)] = now
    try:
        _set_index_value(service, index_path, AUTO_CHECK_KEY, lambda: now)
    except OSError as e:
        logger.warning(
            "blog_check_time_not_stored", service=service, error_type=type(e).__name__
        )
        return False
    return True


# index path -> until when the one-time check sends nothing, in this process
_list_check_holds: dict[str, datetime] = {}


def _hold_list_check(service: str, index_path: Path, reason: str) -> None:
    """Hold the one-time check back for ``LIST_CHECK_HOLD``, also over a restart
    when the index can be written. Blocking."""
    until = datetime.now(timezone.utc) + LIST_CHECK_HOLD
    _list_check_holds[str(index_path)] = until
    stored = True
    try:
        _set_index_value(
            service, index_path, LIST_CHECK_AFTER_KEY, lambda: until.isoformat()
        )
    except OSError:
        stored = False
    logger.warning(
        "blog_list_check_held",
        service=service,
        reason=reason,
        hours=_hours(LIST_CHECK_HOLD),
        stored=stored,
    )


def _is_ahead(until: Optional[datetime], span: timedelta) -> bool:
    """Whether ``until`` is still to come; not when it is further off than
    ``span``, which only a wrong clock can have set."""
    now = datetime.now(timezone.utc)
    return until is not None and now < until <= now + span


def _step(steps: tuple[timedelta, ...], count: object) -> timedelta:
    """The step for the ``count``-th time in a row (from 1); the last one repeats."""
    number = count if isinstance(count, int) else 1
    return steps[min(max(number, 1), len(steps)) - 1]


def _hours(span: timedelta) -> float:
    return round(span.total_seconds() / 3600, 2)


@dataclass
class _RequestLog:
    """What happened to the page requests made inside one :func:`_watch_requests`."""

    failed: bool = False  # an answer other than 200, or none
    skipped: bool = False  # the gate did not let one out
    gone: bool = False  # answered 404 or 410 (also ``failed``)
    unreached: bool = False  # no server was reached (also ``failed``)


_request_log: ContextVar[Optional[_RequestLog]] = ContextVar(
    "blog_request_log", default=None
)


@contextlib.contextmanager
def _watch_requests() -> Iterator[_RequestLog]:
    """Collect the outcome of the page requests this task makes in the block."""
    log = _RequestLog()
    token = _request_log.set(log)
    try:
        yield log
    finally:
        _request_log.reset(token)


_OFFLINE_ERRNOS = frozenset(
    {errno.ECONNREFUSED, errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN}
)
_OFFLINE_WINERRORS = frozenset({1231, 1232})
"""Windows' own codes for an unreachable network or host, which have no such errno."""


def _never_reached(error: BaseException) -> bool:
    """Whether a failed request proves that no server was involved: no name,
    refused, network down or no route. Anything else, such as a reset, a
    disconnect, a timeout or a TLS error, may come from the site."""
    if isinstance(error, aiohttp.ClientConnectorDNSError):
        return True
    if isinstance(error, aiohttp.ClientConnectorCertificateError):
        return False  # reading its ``os_error`` raises: aiohttp never sets it
    return isinstance(error, aiohttp.ClientConnectorError) and (
        error.errno in _OFFLINE_ERRNOS
        or getattr(error.os_error, "winerror", None) in _OFFLINE_WINERRORS
    )


class _BlogRun:
    """The request budget of one run, shared by all its requests.

    - A 429 or 503 ends the run and stands the service down (``STAND_DOWN_STEPS``).
    - ``FAILURES_IN_A_ROW`` or ``FAILURES_PER_RUN`` other failures end it too
      and stand the service down for ``FAILURE_STAND_DOWN``, or for
      ``OFFLINE_STAND_DOWN`` when none of them reached a server.
    - While the service is stood down, also by another run, no request leaves.

    ``by_user`` (the user opened a post) is the exception: it is let out during
    a stand-down, ends in the same way, but never starts or extends one.
    Belongs to one event loop.
    """

    def __init__(self, service: str, index_path: Path, *, by_user: bool = False):
        self.service = service
        self.by_user = by_user
        self.slots = asyncio.Semaphore(REQUESTS_AT_ONCE)
        self.sent = 0
        self.skipped = 0
        self._index_path = index_path
        self._key = str(index_path)
        self._in_a_row = 0
        self._failures = 0
        # Whether a server was reached by a failure of that row; of the run.
        self._row_reached = False
        self._run_reached = False
        self._ended: Optional[str] = None  # why, once it has

    async def begin(self) -> None:
        """Read the service's stored stand-down (once per process)."""
        if not self.by_user:
            await asyncio.to_thread(_read_stand_down, self.service, self._index_path)

    @property
    def ended(self) -> bool:
        """Whether this run may send nothing more. Once true, it stays true."""
        if self._ended is None and not self.by_user:
            with _stand_down_lock:
                state = _stand_downs.get(self._key)
                if state is not None:
                    state = _stand_downs[self._key] = state.cut()
            if state is not None and state.active():
                self._ended = "stand_down"
        return self._ended is not None

    @property
    def pushed_back(self) -> bool:
        """Whether the site answered this very run with 429 or 503."""
        return self._ended in ("http_429", "http_503")

    def session(self, client: aiohttp.ClientSession, *, photos: bool = False) -> Any:
        """``client`` behind the gate; ``photos`` for image files, else pages."""
        return _GatedSession(client, self, photos)

    def note_success(self) -> None:
        self._in_a_row = 0
        self._row_reached = False

    async def note_push_back(self, status: int) -> None:
        """The site answered 429 or 503."""
        if self.ended:
            return
        self._ended = f"http_{status}"
        if not self.by_user:
            await self._stand_down(f"http_{status}", kind="busy", status=status)

    async def note_failure(self, reason: str, *, reached: bool = True) -> None:
        """A request (or what it gave) failed in another way; ``reason`` is a code
        and ``reached`` whether a server had been reached."""
        if self.ended:
            return
        self._in_a_row += 1
        self._failures += 1
        self._row_reached = self._row_reached or reached
        self._run_reached = self._run_reached or reached
        if self._in_a_row < FAILURES_IN_A_ROW and self._failures < FAILURES_PER_RUN:
            return
        self._ended = "failures"
        if not self.by_user:
            in_a_row = self._in_a_row >= FAILURES_IN_A_ROW
            seen = self._row_reached if in_a_row else self._run_reached
            span = FAILURE_STAND_DOWN if seen else OFFLINE_STAND_DOWN
            await self._stand_down(
                f"failures_{reason}", kind="errors" if seen else "offline", span=span
            )

    async def _stand_down(
        self,
        reason: str,
        *,
        kind: str,
        status: Optional[int] = None,
        span: timedelta = FAILURE_STAND_DOWN,
    ) -> None:
        """Start one of length ``span``; for a ``status`` the next step instead."""
        with _stand_down_lock:
            old = _stand_downs.get(self._key, _StandDown())
            if old.active():
                return  # another run was first: the same trouble, counted once
            count = old.consecutive
            if status is not None:
                count += 1
                span = _step(STAND_DOWN_STEPS, count)
            until = datetime.now(timezone.utc) + span
            _stand_downs[self._key] = _StandDown(until, count, kind)
        logger.warning(
            "blog_stand_down_started",
            service=self.service,
            reason=reason,
            status=status,
            hours=_hours(span),
            consecutive=count,
            sent=self.sent,
            failures=self._failures,
        )
        await asyncio.to_thread(_store_stand_down, self.service, self._index_path)

    async def finish(self, *, completed: bool = True) -> None:
        """Close the run. A sync or backup that ``completed`` resets the count of
        stand-downs in a row; the few requests of a member list do not.
        """
        if self.ended or self.skipped:
            logger.info(
                "blog_requests_skipped",
                service=self.service,
                reason=self._ended,
                skipped=self.skipped,
                sent=self.sent,
            )
        if self.by_user or not completed or self.ended or not self.sent:
            return
        with _stand_down_lock:
            old = _stand_downs.get(self._key)
            if old is None or old == _StandDown() or old.active():
                return
            _stand_downs[self._key] = _StandDown()
        await asyncio.to_thread(_store_stand_down, self.service, self._index_path)


class _GatedSession:
    """The part of ``aiohttp.ClientSession`` the scrapers and photo fetches use."""

    def __init__(self, client: aiohttp.ClientSession, run: _BlogRun, photos: bool):
        self._client = client
        self._run = run
        self._photos = photos

    def get(self, url: Any, **kwargs: Any) -> "_GatedRequest":
        return _GatedRequest(self._client, self._run, self._photos, url, kwargs)


class _GatedRequest:
    """One GET behind the gate, used as ``async with session.get(...)``.

    A page's body is read here, so its connection and slot are free while the
    caller works on it. A photo keeps its slot until its body is through.
    """

    def __init__(
        self,
        client: aiohttp.ClientSession,
        run: _BlogRun,
        photos: bool,
        url: Any,
        kwargs: dict[str, Any],
    ):
        self._client = client
        self._run = run
        self._photos = photos
        self._url = url
        self._kwargs = kwargs
        self._request: Any = None
        self._status: Optional[int] = None
        self._holds_slot = False

    def _release(self) -> None:
        if self._holds_slot:
            self._holds_slot = False
            self._run.slots.release()

    async def __aenter__(self) -> Any:
        run, log = self._run, _request_log.get()
        await run.slots.acquire()
        self._holds_slot = True
        entered = False
        try:
            # After the wait for a slot: nothing queued leaves once a run ended.
            if run.ended:
                run.skipped += 1
                if log is not None and not self._photos:
                    log.skipped = True
                raise _RequestsEnded
            run.sent += 1
            try:
                self._request = self._client.get(self._url, **self._kwargs)
                response = await self._request.__aenter__()
                entered = True
                if not self._photos:
                    await response.read()
            except (aiohttp.ClientError, OSError) as e:  # TimeoutError is an OSError
                unreached = not entered and _never_reached(e)
                if log is not None and not self._photos:
                    log.failed = True
                    log.unreached = unreached
                # A malformed URL was never sent.
                if not isinstance(e, aiohttp.InvalidURL):
                    await run.note_failure(type(e).__name__, reached=not unreached)
                raise
            self._status = response.status
            await self._judge(response.status, log)
            if not self._photos:
                self._release()
            return response
        except BaseException:
            self._release()
            if entered:
                await self._request.__aexit__(*sys.exc_info())
            raise

    async def _judge(self, status: int, log: Optional[_RequestLog]) -> None:
        """Count an answer. 404 and 410 are proper answers; so is a photo's other
        4xx, as such a photo is never asked for again."""
        if log is not None and not self._photos and status != 200:
            log.failed = True
            log.gone = status in (404, 410)
        if status in _PUSH_BACK_STATUSES:
            await self._run.note_push_back(status)
        elif self._photos:
            if status >= 500 or status == 408:
                await self._run.note_failure(f"http_{status}")
            elif status != 200:
                self._run.note_success()
        elif status in (200, 404, 410):
            self._run.note_success()
        else:
            await self._run.note_failure(f"http_{status}")

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> Any:
        try:
            if self._photos and isinstance(exc, (aiohttp.ClientError, OSError)):
                await self._run.note_failure(type(exc).__name__)
            elif self._photos and self._status == 200:
                self._run.note_success()
            return await self._request.__aexit__(exc_type, exc, tb)
        finally:
            self._release()


@dataclass(frozen=True)
class ThumbnailDownload:
    """Outcome of one member thumbnail download.

    ``filename`` is the saved file name, or ``None`` when nothing was saved.
    ``transient`` is only meaningful without a ``filename``: ``True`` when a
    later attempt can succeed (network error, timeout, HTTP 408, 429 or 5xx,
    a failed write), ``False`` when it cannot (unsafe id, no URL, a refusal
    such as an off-list host, a redirect off the list, ``too_large`` or an
    HTTP 4xx other than 408 and 429).
    """

    filename: Optional[str]
    transient: bool = False


_TRANSIENT_STATUSES = frozenset({408, 429})
"""HTTP statuses below 500 that a later attempt can still turn into a 200."""


def _transient_status(status: Optional[int]) -> bool:
    """Whether an HTTP ``status`` may turn into a 200 on a later attempt."""
    return status is not None and (status >= 500 or status in _TRANSIENT_STATUSES)


_PUSH_BACK_STATUSES = frozenset({429, 503})
"""HTTP statuses that ask a client to slow down."""

IMAGES_PENDING_KEY = "images_pending"
"""``blog.json`` key: how many missing photos later backups may still ask for.

Written with every photo pass. A file without it predates it, so nothing says
why its missing photos are missing: they are all tried once more."""


def _photo_gap(img_url: str) -> dict:
    """The slot of a photo that just failed in a way that may pass."""
    return {
        "original_url": img_url,
        "local_path": None,
        "retry": True,
        "tries": 1,
        "tried_at": datetime.now(timezone.utc).isoformat(),
    }


def _photo_not_asked(img_url: str) -> dict:
    """The slot of a photo no request was made for: the run had ended."""
    return {"original_url": img_url, "local_path": None, "retry": True, "tries": 0}


def _is_gap(img: object) -> bool:
    """Whether an image slot has a source but no stored file."""
    return (
        isinstance(img, dict)
        and not img.get("local_path")
        and isinstance(img.get("original_url"), str)
        and bool(img["original_url"])
    )


def _photo_tries(img: dict) -> int:
    """Requests already made for a slot (a marked slot without a count: one)."""
    tries = img.get("tries")
    if isinstance(tries, int) and not isinstance(tries, bool):
        return tries
    return 1 if img.get("retry") is True else 0


def _may_retry(img: object) -> bool:
    """Whether backups may still ask for a slot's photo (``PHOTO_MAX_TRIES``)."""
    return (
        isinstance(img, dict)
        and _is_gap(img)
        and img.get("retry") is True
        and _photo_tries(img) < PHOTO_MAX_TRIES
    )


def _photo_due_at(img: object, unmarked: bool) -> Optional[float]:
    """When (epoch seconds) a backup may ask for a slot's photo, or ``None`` for never."""
    if not isinstance(img, dict) or not _is_gap(img):
        return None
    if unmarked:
        return 0.0
    if not _may_retry(img):
        return None
    tried = _parse_published(img.get("tried_at"))
    if tried is None:
        return 0.0
    return tried.timestamp() + PHOTO_RETRY_PAUSE.total_seconds()


def _is_due(due_at: Optional[float], now: float) -> bool:
    """Whether ``due_at`` has come (or is out of reach: the clock was set back)."""
    if due_at is None:
        return False
    return due_at <= now or due_at > now + PHOTO_RETRY_PAUSE.total_seconds()


def _image_slots(content: dict) -> list:
    images = content.get("images")
    return images if isinstance(images, list) else []


def _owed_images(content: dict, now: Optional[float] = None) -> list[int]:
    """Positions in ``content["images"]`` to ask for again.

    With ``now``, what a backup may ask for at that time: a slot marked
    ``retry`` (a timeout, a connection error, HTTP 408, 429 or 5xx) under
    ``PHOTO_MAX_TRIES`` whose ``PHOTO_RETRY_PAUSE`` is over, and every gap of a
    file without :data:`IMAGES_PENDING_KEY`. Without ``now`` (the user opened
    the post), every such gap whatever its count and time. A final refusal
    (404, 403, an off-list host) carries no mark and is never asked for again.
    """
    unmarked = IMAGES_PENDING_KEY not in content
    slots = _image_slots(content)
    if now is None:
        return [
            i
            for i, img in enumerate(slots)
            if _is_gap(img) and (unmarked or img.get("retry") is True)
        ]
    return [
        i for i, img in enumerate(slots) if _is_due(_photo_due_at(img, unmarked), now)
    ]


CHECKED_STORE_PREFIX = "blog_checked:"
"""``media_meta`` key-value prefix of the posts a backup already found readable."""


def _checked_key(base: Path) -> str:
    """The store key of a blogs folder: a hash, never the path."""
    return (
        CHECKED_STORE_PREFIX
        + hashlib.sha256(str(base).encode("utf-8")).hexdigest()[:16]
    )


def _load_checked(base: Path) -> dict[str, list]:
    """``{"<member id>/<blog folder>": [mtime_ns, size, photos due at]}`` of earlier backups."""
    from backend.services import media_meta

    key = _checked_key(base)
    raw = media_meta.kv_get_prefix(key).get(key)
    try:
        data = json.loads(raw) if raw is not None else {}
    except ValueError:
        logger.info("blog_checked_store_unreadable")
        return {}
    return data if isinstance(data, dict) else {}


def _save_checked(base: Path, checked: dict[str, list]) -> None:
    from backend.services import media_meta

    media_meta.kv_set(_checked_key(base), json.dumps(checked))


def _download_reason(
    cache_path: Path, known: object, now: float
) -> tuple[Optional[str], Optional[list]]:
    """Why a post needs a download (``None``: nothing now), and its check record. Blocking.

    ``missing`` (no ``blog.json``, or an empty one), ``damaged`` (it cannot be
    parsed) or ``photos`` (:func:`_owed_images`). The record
    ``[mtime_ns, size, photos due at]`` is stored: while the file is unchanged,
    ``known`` answers without opening it. A file that cannot be reached or
    opened right now says nothing about its content, so it is left alone.
    """
    cache_file = cache_path / "blog.json"
    try:
        found = cache_file.stat()
        if found.st_size <= 0:
            return "missing", None
        if (
            isinstance(known, list)
            and len(known) == 3
            and known[:2] == [found.st_mtime_ns, found.st_size]
            and (known[2] is None or isinstance(known[2], (int, float)))
        ):
            record = known
        else:
            content = _read_blog_json(cache_file)
            unmarked = IMAGES_PENDING_KEY not in content
            due = [
                at
                for img in _image_slots(content)
                if (at := _photo_due_at(img, unmarked)) is not None
            ]
            record = [found.st_mtime_ns, found.st_size, min(due) if due else None]
    except (FileNotFoundError, NotADirectoryError):
        return "missing", None
    except ValueError:
        return "damaged", None
    except OSError as e:
        logger.info("blog_json_unreadable", error_type=type(e).__name__)
        return None, None
    return ("photos" if _is_due(record[2], now) else None), record


def _is_post_on_hold(blog: dict, now: datetime) -> bool:
    """Whether backups leave a post alone for now: its download failed
    (``POST_RETRY_PAUSES``), its page was gone (``GONE_RETRY_PAUSES``) or its
    member's list did not give it."""
    misses = blog.get("list_misses")
    if isinstance(misses, int) and misses >= POST_MAX_MISSES:
        return True
    gone = _count(blog.get("gone_count"))
    if gone and _is_within(blog.get("gone_at"), _step(GONE_RETRY_PAUSES, gone), now):
        return True
    pause = _step(POST_RETRY_PAUSES, _post_failures(blog))
    return _is_within(blog.get("failed_at"), pause, now) or _is_within(
        blog.get("list_tried_at"),
        _step(LIST_WALK_PAUSES, _count(blog.get("list_waits"))),
        now,
    )


def _hidden_posts(rows: object) -> dict[str, dict]:
    """A member's rows with ``removed`` set, by id."""
    return {
        row["id"]: row
        for row in (rows if isinstance(rows, list) else [])
        if isinstance(row, dict)
        and row.get("removed")
        and isinstance(row.get("id"), str)
    }


def _show_post(row: dict, now: datetime) -> None:
    """The site has this post (again): no longer hidden, and no answer counted."""
    row["removed"], row["gone_count"] = False, 0
    row["gone_at"] = now.isoformat()  # the merge on save goes by it


def _show_if_due(row: dict, now: datetime) -> bool:
    """Show a hidden post its member's list names, unless its page was found gone
    less than ``GONE_REVIEW_PAUSE`` ago. An earlier version hid a post after one
    404 and stored no time."""
    if _is_within(row.get("gone_at"), GONE_REVIEW_PAUSE, now):
        return False
    _show_post(row, now)
    return True


def _show_member_with_posts(member_id: str, row: dict) -> None:
    """Take back ``blogs_removed`` from a member with a post that is not hidden."""
    if not row.get("blogs_removed"):
        return
    if all(not isinstance(b, dict) or b.get("removed") for b in row.get("blogs", [])):
        return
    row["blogs_removed"] = False
    row["blogs_removed_at"] = datetime.now(timezone.utc).isoformat()
    logger.info("blog_member_shown_again", member_id=member_id)


def _name_restored_members(service: str, rows: dict, members: dict[str, str]) -> None:
    """Give rows rebuilt under a stand-in id to the listed members of the same name."""
    waiting = {
        member_folder_name(row.get("name"))
        for mid, row in rows.items()
        if mid.startswith(RESTORED_ID_PREFIX)
    }
    if not waiting:
        return
    before = len(rows)
    for member_id, name in members.items():
        if member_id not in rows and member_folder_name(name) in waiting:
            rows[member_id] = {"name": name, "blogs": []}
            before += 1
    _fold_restored(rows)
    logger.info(
        "blog_restored_members_named", service=service, count=before - len(rows)
    )


def _stored_date(value: object) -> Optional[str]:
    """A scraper's date in the form the index stores, or ``None`` when unknown."""
    if isinstance(value, datetime):
        return value.isoformat()
    return value if isinstance(value, str) and _parse_published(value) else None


def lists_to_check(index: dict) -> list[str]:
    """Ids of the members whose list the one-time check may read now.

    Not one it is done with, nor one whose whole read is owed anyway
    (``history_incomplete``), nor one whose last page failed or gave nothing
    ``HISTORY_RETRY_PAUSES`` ago or less; none at all while the check is held
    back (``LIST_CHECK_AFTER_KEY``).
    """
    if _is_ahead(_parse_published(index.get(LIST_CHECK_AFTER_KEY)), LIST_CHECK_HOLD):
        return []
    now = datetime.now(timezone.utc)
    due = []
    for member_id, row in index.get("members", {}).items():
        check = row.get(LIST_CHECK_KEY)
        if not isinstance(check, dict) or check.get("done") is True:
            continue
        if row.get("history_incomplete") is True:
            continue
        failures = _count(check.get("failures"))
        if failures and _is_within(
            check.get("tried_at"), _step(HISTORY_RETRY_PAUSES, failures), now
        ):
            continue
        due.append(member_id)
    return due


class _SlowSession:
    """A gated session for the one-time check: ``LIST_CHECK_PAUSE_S`` before every
    request but the first, and lists read from ``first_page`` on.

    pysaka's list readers always begin at page 0, so the page they ask for is
    moved here. ``stopped`` is read after each pause: then nothing leaves any
    more. Belongs to one task, which asks for one thing at a time.
    """

    def __init__(self, session: Any, stopped: Callable[[], bool]):
        self._session = session
        self._stopped = stopped
        self._asked = False
        self.first_page = 0

    @contextlib.asynccontextmanager
    async def get(
        self, url: Any, *, params: Optional[dict] = None, **kwargs: Any
    ) -> AsyncIterator[Any]:
        if self._asked:
            await asyncio.sleep(LIST_CHECK_PAUSE_S)
            if self._stopped():
                raise _RequestsEnded
        self._asked = True
        if self.first_page:
            params = _from_page(params or {}, self.first_page)
        async with self._session.get(url, params=params, **kwargs) as response:
            yield response


def _from_page(params: dict, first_page: int) -> dict:
    """List parameters moved on by ``first_page`` pages (raises ``ValueError`` when
    they name no page: page 0 must never be taken for a later one)."""
    if "page" in params:
        return {**params, "page": int(params["page"]) + first_page}
    if "st" in params and "rw" in params:  # Nogizaka: offset and page size
        moved = int(params["st"]) + first_page * int(params["rw"])
        return {**params, "st": moved}
    raise ValueError("no page in the list request")


def _post_failures(blog: dict) -> int:
    """How often in a row a post's download has failed."""
    failures = blog.get("failures")
    if isinstance(failures, int) and failures > 0:
        return failures
    return 1 if blog.get("failed_at") else 0


async def _finish_write(write: Callable[..., Any], *args: Any) -> Any:
    """The result of ``write``, run in a worker thread. A cancelled caller still
    waits for it, so nothing appears on disk after the caller has ended."""
    # Not a task: the shutdown cancels every task of the backup loop, and a
    # cancelled one would end while its thread still writes.
    done = asyncio.get_running_loop().run_in_executor(None, write, *args)
    try:
        return await asyncio.shield(done)
    except asyncio.CancelledError:
        while not done.done():
            with contextlib.suppress(asyncio.CancelledError):
                await asyncio.wait({done})
        if not done.cancelled() and (error := done.exception()) is not None:
            logger.warning(
                "blog_write_failed_after_cancel", error_type=type(error).__name__
            )
        raise


JAPAN = timezone(timedelta(hours=9))
"""Japan has no summer time, so a fixed offset is exact."""


def _is_midnight(date: object) -> bool:
    """Whether a stored date has the time 00:00:00 in its own offset."""
    parsed = _parse_published(date)
    return parsed is not None and (parsed.hour, parsed.minute, parsed.second) == (
        0,
        0,
        0,
    )


def _listed_marks(
    service: str, published_at: object, thumbnail: object, *, asked: bool = False
) -> dict[str, bool]:
    """The ``date_only`` / ``details_due`` keys of a row whose date a list gave.

    ``asked``: the post's page has answered, so a missing photo is no gap.
    Nogizaka's list holds the whole post, so there midnight is a real time; only
    a photo may be missing, which the post's text can give once it is stored.
    """
    if get_service_enum(service) is Group.NOGIZAKA46:
        return {} if thumbnail else {"details_due": True}
    marks: dict[str, bool] = {}
    if _is_midnight(published_at):
        marks["date_only"] = marks["details_due"] = True
    elif not thumbnail and not asked:
        marks["details_due"] = True
    return marks


def _found_details(
    row: dict, published_at: object, title: object, thumbnail: object
) -> dict[str, Any]:
    """What a post's page (or stored copy) adds to its index row.

    The day never changes: the post's folder is named after it.
    """
    found: dict[str, Any] = {}
    if row.get("date_only") is True:
        date = _stored_date(published_at)
        if date is not None and blog_date(date) == blog_date(row["published_at"]):
            found["published_at"], found["date_only"] = date, False
    if row.get("details_due") is True:
        if _text(title):
            found["title"] = title
        found["details_due"] = False
    if not row.get("thumbnail") and _thumbnail(thumbnail):
        found["thumbnail"] = thumbnail
    return found


def _stored_details(row: dict, content: dict) -> dict[str, Any]:
    """:func:`_found_details` of a stored ``blog.json``."""
    meta = content.get("meta")
    if not isinstance(meta, dict):
        return {}
    date = meta.get("published_at")
    # Midnight may be a day without a time, unless the file says otherwise.
    exact = meta.get("date_only") is False or not _is_midnight(date)
    first = next(iter(_image_slots(content)), None)
    return _found_details(
        row,
        date if exact else None,
        meta.get("title"),
        first.get("original_url") if isinstance(first, dict) else None,
    )


def _complete_from_disk(base: Path, index: dict) -> int:
    """Complete the rows of ``index`` that only a list gave from the posts already
    stored; returns how many. Asks no site for anything. Blocking.

    A backup that was stopped has stored posts, but not what they add to the rows.
    """
    count = 0
    for member in index.get("members", {}).values():
        stored: Optional[set[str]] = None
        for row in member.get("blogs", []):
            if not isinstance(row, dict) or row.get("details_due") is not True:
                continue
            try:
                folder = _blog_folder(
                    base,
                    member.get("name", ""),
                    row.get("id", ""),
                    blog_date(row.get("published_at")),
                )
                if stored is None:  # one listing per member, not a look per post
                    stored = set(os.listdir(folder.parent))
            except UnsafePath:
                continue
            except OSError:
                break  # nothing of hers is stored
            if folder.name not in stored:
                continue
            try:
                content = _read_blog_json(folder / "blog.json")
            except (OSError, ValueError):
                continue  # not stored whole: a backup fetches it
            details = _stored_details(row, content)
            row.update(details)
            count += bool(details)
    return count


def _post_order(row: dict) -> tuple[datetime, int, str]:
    """Sort key of a post: its date, then its id, as the sites count up. So posts
    of one day without a time keep one order."""
    blog_id = str(row["id"])
    number = int(blog_id) if blog_id.isascii() and blog_id.isdigit() else 0
    return _published_key(row["published_at"]), number, blog_id


def _store_list_check(
    service: str,
    index_path: Path,
    member_id: str,
    name: str,
    check: dict,
    listed: list[dict],
) -> tuple[int, int]:
    """Add what the one-time check found to the index as it is now; returns how
    many posts were added and how many hidden ones are shown again. Blocking.

    ``listed`` holds the rows of a list page. Only posts the index lacks at this
    moment are added: the check's own copy may be hours old, and what a sync or a
    backup knows is better. Posts of the day of her newest stored one or later are
    left to the sync, which reads down to that day and asks their pages. Posts
    without a date wait among ``pending_dates``, as after a sync.

    Raises ``OSError`` when the index cannot be read or written.
    """
    now = datetime.now(timezone.utc)
    with _index_write_lock(service):
        _try_restore_index(service, index_path)
        current = _current_index(service, index_path) or _empty_index()
        row = current.get("members", {}).get(member_id, {})
        stored = row.get("blogs", [])
        held = row.get("pending_dates")
        waiting = list(held) if isinstance(held, list) else []
        known = {b.get("id") for b in [*stored, *waiting] if isinstance(b, dict)}
        hidden = _hidden_posts(stored)
        newest, _ = _incremental_cursor(stored, now)

        added: list[dict] = []
        shown: list[dict] = []
        undated: list[dict] = []
        for post in listed:
            if post["id"] in hidden:
                again = dict(hidden[post["id"]])
                if _show_if_due(again, now):
                    keys = ("id", "removed", "gone_count", "gone_at")
                    shown.append({k: again[k] for k in keys})
            if post["id"] in known:
                continue
            known.add(post["id"])
            date = _parse_published(post["published_at"])
            if date is None:
                undated.append(
                    {
                        "id": post["id"],
                        "first_seen": now.isoformat(),
                        "attempts": 0,
                        "title": post["title"],
                        "url": post["url"],
                        "thumbnail": post["thumbnail"],
                    }
                )
            elif (
                newest is None
                or date.astimezone(JAPAN).date() < newest.astimezone(JAPAN).date()
            ):
                added.append(post)

        member: dict[str, Any] = {
            "name": name,
            "blogs": added + shown,
            LIST_CHECK_KEY: check,
        }
        if undated:
            waiting += undated
            if len(waiting) > PENDING_DATES_MAX:
                logger.warning(
                    "blog_pending_dropped",
                    service=service,
                    reason="cap",
                    count=len(waiting) - PENDING_DATES_MAX,
                )
            member["pending_dates"] = waiting[-PENDING_DATES_MAX:]
        merged = _merge_blog_index(current, {"members": {member_id: member}})
        _store_index(service, index_path, merged)
    return len(added), len(shown)


async def _no_pages() -> AsyncIterator[Any]:
    """A list read that asks for nothing."""
    entry: Any
    for entry in ():
        yield entry


def _history_pause(row: dict) -> timedelta:
    """The wait after a member's last failed whole read."""
    return _step(HISTORY_RETRY_PAUSES, row.get("history_failures"))


def _oldest_post(rows: list) -> tuple[Optional[str], Optional[datetime]]:
    """Id and date of a member's oldest stored post the site still has."""
    dated = [
        (date, row.get("id"))
        for row in rows
        if isinstance(row, dict)
        and not row.get("removed")
        and (date := _parse_published(row.get("published_at"))) is not None
    ]
    if not dated:
        return None, None
    date, blog_id = min(dated, key=lambda pair: pair[0])
    return blog_id, date


async def _close_pages(pages: Any) -> None:
    """End a scraper's page generator that was left early, releasing its connection."""
    close = getattr(pages, "aclose", None)
    if close is not None:
        await close()


def _load_cached_blog(cache_path: Path, service: Optional[str]) -> Optional[dict]:
    """The stored post, or ``None`` when it must be fetched. Blocking.

    ``None`` for no ``blog.json`` and for one that cannot be parsed (logged as
    ``blog_json_damaged``). Any other read error is raised.
    """
    try:
        return _read_blog_json(cache_path / "blog.json")
    except FileNotFoundError:
        return None
    except ValueError as e:
        logger.warning(
            "blog_json_damaged", service=service, error_type=type(e).__name__
        )
        return None


class _DownloadStopped(Exception):
    """The backup was stopped before this post was complete; nothing was recorded."""


def _is_stopped(cancel_event: Optional[threading.Event]) -> bool:
    return cancel_event is not None and cancel_event.is_set()


@dataclass
class BlogDownloadItem:
    """Item in the blog content download queue."""

    blog_id: str
    member_id: str
    member_name: str
    title: str
    published_at: str
    url: str
    cache_path: Path
    # The service the blog belongs to: its write bumps only that service's
    # gallery version (``None``: unknown, every service's).
    service: Optional[str] = None
    # The stored text is good; only photos owed from an earlier run are fetched.
    images_only: bool = False
    # Downloads that failed in a row; such a post waits until all others are done.
    failures: int = 0
    # Its index row; read only.
    row: dict = field(default_factory=dict)
    # What its page adds to that row (``_found_details``), once it was fetched.
    details: dict[str, Any] = field(default_factory=dict)


def _build_blog_content(
    blog_id: str,
    member_name: str,
    title: str,
    published_at: str,
    url: str,
    html: str,
    images: list[dict],
) -> dict:
    """Build blog content dict for caching and API responses.

    Metadata (title, published_at) comes from the index — the single source
    of truth.  HTML content and images come from the scraper detail fetch.
    """
    return {
        "meta": {
            "id": blog_id,
            "member_name": member_name,
            "title": title,
            "published_at": published_at,
            "url": url,
        },
        "content": {
            "html": html,
        },
        "images": images,
    }


class BlogService:
    def __init__(self):
        pass

    # =========================================================================
    # Path helpers
    # =========================================================================

    def get_blogs_base_path(self, service: str) -> Path:
        """Get base path for blogs storage."""
        validate_service(service)
        display_name = get_service_display_name(service)
        return cast(Path, get_output_dir() / display_name / "blogs")

    def get_blog_index_path(self, service: str) -> Path:
        """Get path to blog index file."""
        return self.get_blogs_base_path(service) / "index.json"

    def get_blog_cache_path(
        self, service: str, member_name: str, blog_id: str, date: str
    ) -> Path:
        """Get path to cached blog content (raises ``UnsafePath``: see ``_blog_folder``)."""
        return _blog_folder(
            self.get_blogs_base_path(service), member_name, blog_id, date
        )

    def get_member_thumbnails_path(self, service: str) -> Path:
        """Get path to member thumbnails directory."""
        return self.get_blogs_base_path(service) / "member_thumbnails"

    def get_members_cache_path(self, service: str) -> Path:
        """Get path to members cache file."""
        return self.get_member_thumbnails_path(service) / "members_cache.json"

    # =========================================================================
    # Index operations
    # =========================================================================

    async def load_blog_index(self, service: str) -> Dict[Any, Any]:
        """The stored blog index; an empty one when there is none.

        Read and parsed in a worker thread, and only when the file changed
        (:func:`_load_index_shared`, which also replaces a damaged file by an
        index of the posts on disk). The object is shared between callers: a
        caller that changes it works on its own copy. One that cannot be opened
        right now gives an empty index with ``unreadable`` set, which must not
        be taken for the state of the archive.
        """
        index_path = self.get_blog_index_path(service)
        try:
            index = await asyncio.to_thread(_load_index_shared, service, index_path)
            if index is not None:
                return index
        except Exception as e:
            logger.error(
                "blog_index_load_failed",
                service=service,
                error_type=type(e).__name__,
            )
            return {**_empty_index(), "unreadable": True}
        return _empty_index()

    async def save_blog_index(self, service: str, index: dict, *, merge: bool = True):
        """Save blog index to disk (atomic write via temp file + rename).

        SD-BE-SVC-05: by default this merges ``index`` onto the latest on-disk
        state under a per-service lock, so a concurrent writer (backup thread vs
        main-loop API sync, or a superseded run vs its replacement) can't silently
        clobber the other's changes. The read-merge-write critical section runs in
        a worker thread, so it can't stall an event loop; ``clear_cache`` holds the
        same lock while it deletes, and a save waits for it. Pass ``merge=False``
        for a full replace (e.g. clear-cache style overwrites). A damaged file is
        set aside first and ``index`` merged onto one of the posts on disk; one
        that cannot be opened is not written over: its ``OSError`` is raised.
        """
        index_path = self.get_blog_index_path(service)

        def _locked_write() -> None:
            with _index_write_lock(service):
                _try_restore_index(service, index_path)
                current = _current_index(service, index_path)
                to_write = index
                if merge and current is not None:
                    to_write = _merge_blog_index(current, index)
                _store_index(service, index_path, to_write)

        await asyncio.to_thread(_locked_write)

    async def _atomic_write(self, path: Path, data) -> None:
        """Write text or bytes atomically (temp file + os.replace) so an
        interrupted/crashed write can never leave a partial file — which would
        otherwise look complete and be skipped forever on the next backup.

        The whole write runs in a worker thread. A cancelled caller still
        waits for that thread, so no file appears after the caller has ended
        (an abandoned backup must not write into a tree being cleared)."""
        await _finish_write(_write_file_atomic, path, data)

    @staticmethod
    def _is_blog_cached(cache_path: Path) -> bool:
        """A blog counts as cached only if its blog.json exists and is non-empty.
        A missing or zero-byte file (e.g. an interrupted download) is treated as
        NOT cached, so the next backup re-downloads it (self-healing resume)."""
        try:
            return (cache_path / "blog.json").stat().st_size > 0
        except OSError:
            return False

    async def get_blog_members(self, service: str) -> Dict[str, str]:
        """Members who have blogs for a service, from the site.

        While the service is stood down, or when the site's list cannot be read,
        those of the stored index.
        """
        members, _from_index = await self.read_blog_members(service)
        return members

    async def read_blog_members(self, service: str) -> tuple[Dict[str, str], bool]:
        """:meth:`get_blog_members`, and whether the names are the stored index's.

        ``False`` with the site's own list, and for a service without blogs.
        """
        validate_service(service)
        if not _is_blog_supported(service):
            return {}, False
        group = get_service_enum(service)

        run = await self._begin_run(service)
        from_index = False
        try:
            async with aiohttp.ClientSession() as session:
                scraper = get_scraper(group, run.session(session))
                members = cast(Dict[str, str], await scraper.get_members())
        except (_RequestsEnded, BlogListError) as e:
            logger.info(
                "blog_members_from_stored_index", service=service, **_failure_codes(e)
            )
            index = await self.load_blog_index(service)
            members = {
                mid: _text(row.get("name")) for mid, row in index["members"].items()
            }
            from_index = True
        await run.finish(completed=False)
        return members, from_index

    async def _begin_run(self, service: str, *, by_user: bool = False) -> _BlogRun:
        """A run of requests for ``service``, with its stand-down read."""
        run = _BlogRun(service, self.get_blog_index_path(service), by_user=by_user)
        await run.begin()
        return run

    # =========================================================================
    # Member thumbnails with caching
    # =========================================================================

    def _compute_members_hash(self, members: list[dict]) -> str:
        """Compute content hash for member data to detect changes.

        Since member images change together as a group (except ポカ),
        we hash the entire member list to detect any changes.
        """
        # Sort by ID for consistent hashing
        sorted_members = sorted(members, key=lambda m: m["id"])
        content = json.dumps(sorted_members, sort_keys=True)
        return hashlib.sha256(content.encode()).hexdigest()[:16]

    async def _load_members_cache(self, service: str) -> Optional[Dict[str, Any]]:
        """Load members cache from disk."""
        cache_path = self.get_members_cache_path(service)
        if cache_path.exists():
            try:
                async with aiofiles.open(cache_path, "r", encoding="utf-8") as f:
                    return cast(Optional[Dict[str, Any]], json.loads(await f.read()))
            except Exception as e:
                logger.warning(
                    "members_cache_load_failed",
                    service=service,
                    error_type=type(e).__name__,
                )
        return None

    async def _save_members_cache(self, service: str, cache: dict):
        """Save members cache to disk."""
        cache_path = self.get_members_cache_path(service)
        await self._atomic_write(
            cache_path, json.dumps(cache, ensure_ascii=False, indent=2)
        )

    async def _download_member_thumbnail(
        self,
        session: aiohttp.ClientSession,
        member_id: str,
        thumbnail_url: str,
        thumbnails_dir: Path,
    ) -> ThumbnailDownload:
        """Download one member thumbnail; a :class:`ThumbnailDownload`.

        ``filename`` is the local file name, or ``None`` with ``transient``
        telling whether a retry can help.

        ``member_id`` names the file, so it must be ``safe_paths.is_safe_id``
        and ``thumbnail_url`` a non-empty string; otherwise nothing is fetched
        and ``member_thumbnail_rejected`` (``reason`` ``member_id`` or ``url``)
        is logged (security audit 2026-11-13). The file is
        ``<member_id><ext>`` with ``ext`` from :func:`_thumbnail_ext`, written
        atomically inside ``thumbnails_dir``. A non-200 answer logs
        ``thumbnail_download_failed`` (``status``), any other failure
        ``thumbnail_download_error`` (``error_type``); never an id or a URL.
        The fetch goes through ``remote_images.fetch_official_image`` (official
        https hosts, checked redirects, 10 MiB cap); a refusal logs
        ``thumbnail_download_refused`` (``reason``). Only a network or write
        error, HTTP 408, 429 or 5xx is transient; a rejected id or URL and
        every other refusal is permanent.
        """
        if not is_safe_id(member_id):
            logger.warning("member_thumbnail_rejected", reason="member_id")
            return ThumbnailDownload(None)
        if not isinstance(thumbnail_url, str) or not thumbnail_url:
            logger.warning("member_thumbnail_rejected", reason="url")
            return ThumbnailDownload(None)
        try:
            content, content_type = await fetch_official_image(session, thumbnail_url)
            ext = _thumbnail_ext(content_type, thumbnail_url)
            local_filename = f"{member_id}{ext}"
            await self._atomic_write(
                join_within(thumbnails_dir, local_filename), content
            )
            # A thumbnail saved earlier under another extension would win in
            # get_member_thumbnail_path; only the new file may remain.
            for other in _THUMBNAIL_EXTS:
                if other != ext:
                    try:
                        join_within(thumbnails_dir, f"{member_id}{other}").unlink(
                            missing_ok=True
                        )
                    except OSError as e:
                        logger.warning(
                            "member_thumbnail_sibling_unlink_failed",
                            error_type=type(e).__name__,
                        )
            return ThumbnailDownload(local_filename)
        except RemoteImageRefused as e:
            if e.reason == "status":
                logger.warning("thumbnail_download_failed", status=e.status)
                return ThumbnailDownload(None, transient=_transient_status(e.status))
            logger.warning("thumbnail_download_refused", reason=e.reason)
            return ThumbnailDownload(None)
        except Exception as e:
            logger.warning("thumbnail_download_error", error_type=type(e).__name__)
            return ThumbnailDownload(None, transient=True)

    async def get_members_with_thumbnails(self, service: str) -> List[Dict[Any, Any]]:
        """Get blog members with locally cached thumbnails.

        Uses content hash caching: fetches member data from official site,
        compares hash with cached data, and re-downloads thumbnails only
        if data has changed or the last download was incomplete. Images are
        cached locally. When the site cannot be reached, or is stood down, the
        cached list is returned; without one the error is raised.

        Args:
            service: Service name.

        Returns:
            List of member dicts with id, name, and local thumbnail filename.
        """
        validate_service(service)
        group = get_service_enum(service)

        # All three groups now support thumbnails
        if group not in (Group.HINATAZAKA46, Group.SAKURAZAKA46, Group.NOGIZAKA46):
            # Fall back to basic members for other groups
            members = await self.get_blog_members(service)
            return [
                {"id": mid, "name": name, "thumbnail": None}
                for mid, name in members.items()
            ]

        run = await self._begin_run(service)
        members_listed = await self._members_with_thumbnails(service, group, run)
        await run.finish(completed=False)
        return members_listed

    async def _members_with_thumbnails(
        self, service: str, group: Group, run: _BlogRun
    ) -> List[Dict[Any, Any]]:
        """:meth:`get_members_with_thumbnails` within ``run``."""
        thumbnails_dir = self.get_member_thumbnails_path(service)

        connector = aiohttp.TCPConnector(limit=6)
        async with aiohttp.ClientSession(connector=connector) as session:
            scraper = get_scraper(group, run.session(session))
            # get_members_with_thumbnails is implemented on every concrete scraper
            # but not declared on the BaseBlogScraper return type of get_scraper;
            # cast so mypy accepts the call (present at runtime for all groups).
            try:
                listed = await cast(Any, scraper).get_members_with_thumbnails() or []
            except (aiohttp.ClientError, OSError, _RequestsEnded) as e:
                # Offline: the copy on disk still opens every timeline and gallery.
                saved = await self._load_members_cache(service)
                cached_members = saved.get("members") if saved else None
                logger.warning(
                    "members_fetch_failed",
                    service=service,
                    error_type=type(e).__name__,
                    served_cache=bool(cached_members),
                )
                if not cached_members:
                    raise
                return cast(List[Dict[Any, Any]], cached_members)
            # The member id names the thumbnail file (security audit 2026-11-13).
            fresh_members = [
                m
                for m in listed
                if is_safe_id(getattr(m, "id", None))
                and isinstance(getattr(m, "name", None), str)
            ]
            if len(fresh_members) != len(listed):
                logger.warning(
                    "member_thumbnail_rejected",
                    service=service,
                    reason="member_id",
                    count=len(listed) - len(fresh_members),
                )

            if not fresh_members:
                logger.warning("no_members_fetched", service=service)
                # Return cached data if available
                cache = await self._load_members_cache(service)
                if cache:
                    return cast(List[Dict[Any, Any]], cache.get("members", []))
                return []

            # Convert to dict format for hashing
            fresh_data = [
                {"id": m.id, "name": m.name, "thumbnail_url": m.thumbnail_url}
                for m in fresh_members
            ]
            fresh_hash = self._compute_members_hash(fresh_data)

            # Load existing cache
            cache = await self._load_members_cache(service)

            # Check if we need to re-download thumbnails
            if cache and cache.get("hash") == fresh_hash:
                # Content unchanged, return cached members
                logger.debug("members_cache_hit", service=service)
                return cast(List[Dict[Any, Any]], cache.get("members", []))

            logger.info(
                "members_cache_miss_downloading",
                service=service,
                fresh_hash=fresh_hash,
                cached_hash=cache.get("hash") if cache else None,
            )

            # A previous pass for this same member list that only failed
            # transiently: keep what it saved and retry just those members.
            kept: dict[str, dict] = {}
            retry_ids: set[str] = set()
            if cache and cache.get("pending_hash") == fresh_hash:
                retry_ids = set(cache.get("transient_failed", []))
                kept = {m["id"]: m for m in cache.get("members", []) if "id" in m}

            # Download all thumbnails (they change together)
            thumbnails_dir.mkdir(parents=True, exist_ok=True)

            result_members: list[dict] = []
            transient_ids: list[str] = []

            async def download_and_add(member: MemberInfo):
                if member.id in kept and member.id not in retry_ids:
                    result_members.append(kept[member.id])
                    return
                outcome = await self._download_member_thumbnail(
                    run.session(session, photos=True),
                    member.id,
                    member.thumbnail_url,
                    thumbnails_dir,
                )
                if outcome.filename is None and outcome.transient:
                    transient_ids.append(member.id)
                result_members.append(
                    {
                        "id": member.id,
                        "name": member.name,
                        "thumbnail": outcome.filename,
                    }
                )

            await asyncio.gather(*[download_and_add(m) for m in fresh_members])

            # Sort by ID for consistency
            result_members.sort(key=lambda m: m["id"])

            failed = len(transient_ids)
            # The hash says "these thumbnails are on disk": only a download
            # without a transient failure may store it, else the next call
            # retries those members (a permanent failure, such as a 404 or an
            # unsafe id, would never succeed and must not block it).
            new_cache: dict[str, Any] = {
                "hash": None if failed else fresh_hash,
                "members": result_members,
            }
            if failed:
                new_cache["pending_hash"] = fresh_hash
                new_cache["transient_failed"] = sorted(transient_ids)
            await self._save_members_cache(service, new_cache)
            if failed:
                logger.warning(
                    "members_thumbnails_incomplete",
                    service=service,
                    failed=failed,
                    count=len(result_members),
                )

            logger.info(
                "members_thumbnails_cached",
                service=service,
                count=len(result_members),
            )

            return result_members

    def get_member_thumbnail_path(self, service: str, member_id: str) -> Optional[Path]:
        """Path to a member's cached thumbnail image, or None.

        ``member_id`` comes from the request path: anything that is not
        ``safe_paths.is_safe_id`` (a separator, ``:``, ``..``, a device name)
        logs ``member_thumbnail_rejected`` (``reason=member_id``) and returns
        None before any filesystem call (security audit 2026-11-13). Looks for
        ``<member_id>.jpg``, ``.png`` then ``.webp`` in the service's
        ``member_thumbnails`` folder.
        """
        if not is_safe_id(member_id):
            logger.warning("member_thumbnail_rejected", reason="member_id")
            return None
        thumbnails_dir = self.get_member_thumbnails_path(service)
        if not thumbnails_dir.exists():
            return None
        for ext in _THUMBNAIL_EXTS:
            path = join_within(thumbnails_dir, f"{member_id}{ext}")
            if path.exists():
                return path
        return None

    # =========================================================================
    # Stage 1: Metadata sync (fast)
    # =========================================================================

    async def sync_blog_metadata(
        self,
        service: str,
        progress_callback=None,
        cancel_event: Optional[threading.Event] = None,
        *,
        run: Optional[_BlogRun] = None,
    ) -> dict:
        """
        Stage 1: Sync blog metadata (titles, dates, URLs) for all members.

        FAST: Uses get_blogs_metadata() which parses list pages only.
        No individual blog detail fetches needed.

        Uses concurrent fetching:
        - Concurrency is managed by the global AdaptivePool

        A member's whole list (at most pysaka's 100-page cap) is read on the
        first sync, while she has no stored post, and while her row says
        ``history_incomplete``: her last whole read did not reach the end of
        the list; the posts it did reach are stored. The next whole read waits
        ``HISTORY_RETRY_PAUSES`` after that one and starts at page 1, as pysaka
        offers no other start. A read that gave no entry and left nothing
        stored has no such wait: it cost one request.
        Otherwise the read ends at her newest stored post, after
        ``KNOWN_ROWS_STOP`` stored posts in a row, at a stored post once
        ``UNDATED_ROWS_STOP`` rows were read and none had a readable date, or
        after 5 pages when no stored date can serve as that cursor.

        While the lists are read, the members finished so far are saved after
        every ``INDEX_SAVE_EVERY_MEMBERS``-th of them, unless none since the
        last save gave a changed row with posts, or the sync was stopped. The
        index says ``last_run_finished`` ``False`` from the start until the
        sync ends without raising, being cancelled or standing down.

        Args:
            run: The backup's request budget; without one the sync has its own.

        Returns:
            Updated index dict with metadata for all members. ``sync_failed``
            is set, and ``last_sync`` not stamped, when every member failed,
            the site listed no member or its member list was refused or
            unreadable (then also ``sync_failed_reason`` ``no_members``), that
            list met a network error (``members_unreachable``), the site is stood
            down (``stand_down``) or the stored index cannot be opened
            (``index_unreadable``). What
            was read until then is saved; when every member failed, only if
            a member with stored posts had her whole read cut short. The saves
            made while listing are apart from this.
        """
        validate_service(service)
        if not _is_blog_supported(service):
            logger.info(f"Skipping blog metadata sync for {service} (not supported)")
            return {}
        if run is not None:
            return await self._sync_metadata(
                service, run, progress_callback, cancel_event
            )
        run = await self._begin_run(service)
        index = await self._sync_metadata(service, run, progress_callback, cancel_event)
        await run.finish(
            completed=not _is_stopped(cancel_event) and not index.get("sync_failed")
        )
        return index

    async def _sync_metadata(
        self,
        service: str,
        run: _BlogRun,
        progress_callback,
        cancel_event: Optional[threading.Event],
    ) -> dict:
        """:meth:`sync_blog_metadata` within ``run``."""
        group = get_service_enum(service)

        # The loaded index is shared with every reader; this one is changed.
        index = await asyncio.to_thread(
            copy.deepcopy, await self.load_blog_index(service)
        )

        if run.ended:
            index["sync_failed"] = True
            index["sync_failed_reason"] = "stand_down"
            return index
        if index.get("unreadable"):
            # Not an empty archive: reading every list again would be for nothing.
            index["sync_failed"] = True
            index["sync_failed_reason"] = "index_unreadable"
            return index
        # Also in the snapshot: every save of this run carries it.
        index[RUN_FINISHED_KEY] = False
        index_path = self.get_blog_index_path(service)
        await asyncio.to_thread(_mark_listing, service, index_path, False)
        await self._complete_rows(service, index)

        is_first_sync = not index.get("members")
        # Nogizaka has none: pysaka looks for a post through up to 100 pages of the
        # whole group's list, whose row holds nothing that hers did not.
        has_post_pages = group is not Group.NOGIZAKA46

        connector = aiohttp.TCPConnector(limit=REQUESTS_AT_ONCE)
        async with aiohttp.ClientSession(connector=connector) as session:
            scraper = get_scraper(group, run.session(session))
            try:
                listed = await scraper.get_members()
            except _RequestsEnded:  # another run was told to stand down just now
                listed = {}
            except BlogListError as e:
                logger.warning(
                    "blog_member_list_failed", service=service, **_failure_codes(e)
                )
                if e.reason == "network":
                    # A backup would only fail post by post.
                    index["sync_failed"] = True
                    index["sync_failed_reason"] = "members_unreachable"
                    if not run.ended:
                        index[RUN_FINISHED_KEY] = True
                        await asyncio.to_thread(
                            _mark_listing, service, index_path, True
                        )
                    return index
                listed = {}  # goes on as no_members: known posts are backed up
            members = _safe_blog_members(service, listed)
            _name_restored_members(service, index.setdefault("members", {}), members)
            completed = 0
            total = len(members)
            # Blog entries whose id cannot name a folder (security audit 2026-11-13).
            rejected_blogs = 0
            skipped_dates = 0
            pending_resolved = 0
            pending_dropped: dict[str, int] = {}
            # Members with stored posts whose whole read was cut short.
            cut_short = 0
            # Members newly marked for the one-time check; hidden posts shown again.
            checks_due = 0
            shown_again = 0
            # Incremental reads ended for want of a readable date; the rows they read.
            stopped_undated = 0
            undated_rows = 0
            # Members whose listing has finished, in the order they did.
            finished_ids: list[str] = []
            unsaved = False
            saving = asyncio.Lock()

            async def checkpoint() -> None:
                """Save the finished members; one save at a time."""
                nonlocal unsaved
                async with saving:
                    if _is_stopped(cancel_event):
                        return  # a stopped sync saves nothing more
                    unsaved = False
                    # Only finished rows, copied: others are still being changed.
                    rows = {mid: index["members"][mid] for mid in finished_ids}
                    snapshot = await asyncio.to_thread(
                        copy.deepcopy, {**index, "members": rows}
                    )
                    if _is_stopped(cancel_event):
                        return
                    try:
                        await self.save_blog_index(service, snapshot, merge=True)
                    except OSError as e:
                        unsaved = True
                        logger.warning(
                            "blog_index_checkpoint_failed",
                            service=service,
                            error_type=type(e).__name__,
                        )

            async def note_finished(member_id: str, before: dict) -> None:
                nonlocal unsaved
                if _is_stopped(cancel_event):
                    return
                finished_ids.append(member_id)
                row = index["members"][member_id]
                unsaved = unsaved or bool(row["blogs"] and row != before)
                if len(finished_ids) % INDEX_SAVE_EVERY_MEMBERS:
                    return
                if unsaved:
                    await checkpoint()
                else:
                    logger.info(
                        "blog_index_checkpoint_skipped",
                        service=service,
                        reason="nothing_new",
                        members=len(finished_ids),
                    )

            async def sync_member(member_id: str, member_name: str):
                nonlocal completed
                if cancel_event and cancel_event.is_set():
                    return
                if run.ended:
                    run.skipped += 1
                    completed += 1
                    raise _RequestsEnded
                if progress_callback:
                    await progress_callback(
                        f"Scanning {member_name} ({completed + 1}/{total})"
                    )
                before = copy.deepcopy(
                    index["members"].get(member_id)
                    or {"name": member_name, "blogs": []}
                )
                try:
                    await _sync_one(member_id, member_name)
                except Exception:
                    await note_finished(member_id, before)
                    raise
                finally:
                    # A failed member still counts as processed (progress total).
                    completed += 1
                await note_finished(member_id, before)

            async def _sync_one(member_id: str, member_name: str):
                nonlocal rejected_blogs, skipped_dates, pending_resolved, cut_short
                nonlocal checks_due, shown_again, stopped_undated, undated_rows

                if member_id not in index["members"]:
                    index["members"][member_id] = {"name": member_name, "blogs": []}
                stored_count = len(index["members"][member_id]["blogs"])
                owes_history = (
                    index["members"][member_id].get("history_incomplete") is True
                )

                existing_ids = {
                    b.get("id")
                    for b in index["members"][member_id]["blogs"]
                    if isinstance(b, dict)
                }

                # Bind datetime unconditionally: it is also used below (the
                # isinstance check when appending blogs). A local import inside the
                # `if` branch made `datetime` a function-local for the whole scope,
                # so a first sync (branch skipped) hit an unbound local.
                from datetime import datetime, timezone

                # For incremental sync, use since_date to stop early when hitting old blogs
                # This avoids paginating through entire history just to find no new posts
                since_date = None
                history_held = owes_history and _is_within(
                    index["members"][member_id].get("history_tried_at"),
                    _history_pause(index["members"][member_id]),
                    datetime.now(timezone.utc),
                )
                if history_held:
                    logger.info(
                        "blog_history_retry_held", service=service, stored=stored_count
                    )
                read_all = (
                    is_first_sync
                    or not stored_count
                    or (owes_history and not history_held)
                )
                if not read_all:
                    since_date, ignored = _incremental_cursor(
                        index["members"][member_id]["blogs"],
                        datetime.now(timezone.utc),
                    )
                    if ignored:
                        logger.info(
                            "blog_cursor_rows_ignored", service=service, count=ignored
                        )

                # Posts skipped earlier for an unknown date: ask their detail
                # page again (they are older than the cursor by now).
                now = datetime.now(timezone.utc)
                member_row = index["members"][member_id]
                pending, dropped = _clean_pending(member_row.get("pending_dates"), now)
                pending = [p for p in pending if p["id"] not in existing_ids]
                batch = pending[:PENDING_RETRIES_PER_SYNC]
                if not has_post_pages:
                    if pending:
                        logger.info(
                            "blog_pending_not_asked",
                            service=service,
                            count=len(pending),
                        )
                    batch = []
                if cancel_event and cancel_event.is_set():
                    batch = []
                waiting = pending[len(batch) :]

                async def retry_pending(item: dict):
                    try:
                        with _watch_requests() as asked:
                            (
                                thumb,
                                detail_date,
                                detail_title,
                            ) = await scraper.get_blog_detail_metadata(item["id"])
                    except Exception as e:
                        # No answer from the detail page: this says nothing
                        # about the date, so it is not one of the attempts.
                        logger.info(
                            "blog_pending_retry_failed",
                            service=service,
                            error_type=type(e).__name__,
                        )
                        return item, False, None, None, None
                    # The scraper hides both. A page that is gone is an answer.
                    if asked.skipped or (asked.failed and not asked.gone):
                        return item, False, None, None, None
                    return item, True, thumb, detail_date, detail_title

                retried = await asyncio.gather(*[retry_pending(p) for p in batch])
                for item, answered, thumb, detail_date, detail_title in retried:
                    if isinstance(detail_date, datetime):
                        stored_date: Optional[str] = detail_date.isoformat()
                    elif isinstance(detail_date, str) and _parse_published(detail_date):
                        stored_date = detail_date
                    else:
                        stored_date = None
                    if stored_date is not None:
                        index["members"][member_id]["blogs"].append(
                            {
                                "id": item["id"],
                                "title": _text(detail_title) or item["title"],
                                "published_at": stored_date,
                                "url": item["url"],
                                "thumbnail": _thumbnail(thumb) or item["thumbnail"],
                            }
                        )
                        existing_ids.add(item["id"])
                        pending_resolved += 1
                        continue
                    if not answered:
                        waiting.append(item)
                        continue
                    item["attempts"] += 1
                    if item["attempts"] >= PENDING_MAX_ATTEMPTS:
                        dropped["attempts"] = dropped.get("attempts", 0) + 1
                    else:
                        waiting.append(item)
                pending = waiting

                # Use fast metadata method - parses list pages only
                # Pass member_name to filter out "featured" blogs from other members
                # (Sakurazaka list pages sometimes include blogs from other members)
                new_entries = []
                needs_detail: list[tuple[int, dict]] = []
                scan_error: Optional[Exception] = None
                known_in_a_row = 0
                dated = False  # whether a row of this read had a readable date
                # What the list read came to: ids, the last one, the oldest date.
                given: set[str] = set()
                last_given: Optional[str] = None
                reached: Optional[datetime] = None
                oldest_id, oldest_date = _oldest_post(member_row["blogs"])
                hidden = _hidden_posts(member_row["blogs"])
                # Rows that only a list gave; those this read meets again.
                due = {
                    row["id"]: row
                    for row in member_row["blogs"]
                    if isinstance(row, dict) and row.get("details_due") is True
                }
                met: list[dict] = []

                pages = (
                    # Nothing stored and her last read gave posts it could not
                    # date: a long read that waits like any other.
                    _no_pages()
                    if history_held and not stored_count
                    else scraper.get_blogs_metadata(
                        member_id,
                        since_date=since_date,
                        # The cursor ends an incremental read, so a long absence
                        # leaves no gap; 5 pages bound a read without one.
                        max_pages=MAX_PAGES_SAFETY_CAP
                        if read_all or since_date is not None
                        else 5,
                        member_name=member_name,
                    )
                )
                try:
                    with _watch_requests() as asked:
                        async for entry in pages:
                            if _is_stopped(cancel_event):
                                return  # a stopped sync saves nothing more
                            given.add(entry.id)
                            last_given = entry.id
                            if (row := hidden.pop(entry.id, None)) is not None:
                                shown_again += _show_if_due(row, now)
                            if (row := due.pop(entry.id, None)) is not None:
                                met.append(row)
                            seen_at = entry.published_at
                            if isinstance(seen_at, str):
                                seen_at = _parse_published(seen_at)
                            if isinstance(seen_at, datetime) and seen_at.tzinfo:
                                reached = min(reached or seen_at, seen_at)
                            dated = dated or isinstance(seen_at, datetime)
                            known_in_a_row = (
                                known_in_a_row + 1 if entry.id in existing_ids else 0
                            )
                            if not read_all and known_in_a_row >= KNOWN_ROWS_STOP:
                                # Some row had a readable date, yet no date ended
                                # the read. (A read with none ends at the stop below.)
                                logger.warning(
                                    "blog_list_stopped_at_known", service=service
                                )
                                break
                            if (
                                not read_all
                                and not dated
                                and len(given) >= UNDATED_ROWS_STOP
                                and entry.id in existing_ids
                            ):
                                # No date can end this read. It ends at a stored
                                # post: every row above it has been read.
                                stopped_undated += 1
                                undated_rows += len(given)
                                break
                            if not is_safe_id(entry.id):
                                rejected_blogs += 1
                                continue
                            if entry.id not in existing_ids:
                                blog_data = {
                                    "id": entry.id,
                                    "title": entry.title,
                                    "published_at": entry.published_at,
                                    "url": entry.url,
                                    "thumbnail": entry.images[0]
                                    if entry.images
                                    else None,
                                }
                                new_entries.append(blog_data)
                                # Sakurazaka list pages have incomplete data (no time,
                                # no thumbnails, possibly truncated titles), so the
                                # detail page is the single source of truth.
                                # The detail page also supplies a date the list page
                                # could not give (security audit 2026-11-13).
                                unknown_date = (
                                    not isinstance(blog_data["published_at"], datetime)
                                    and _parse_published(blog_data["published_at"])
                                    is None
                                )
                                if has_post_pages and (
                                    not blog_data["thumbnail"] or unknown_date
                                ):
                                    needs_detail.append(
                                        (len(new_entries) - 1, blog_data)
                                    )
                    if asked.failed or asked.skipped:
                        raise _RequestsEnded if asked.skipped else _ListCut
                except Exception as e:
                    if not read_all:
                        # Storing the newest posts would move the cursor past
                        # the unread ones; the next sync reads them all again.
                        raise
                    scan_error = e
                finally:
                    await _close_pages(pages)

                async def complete(row: dict) -> None:
                    try:
                        with _watch_requests() as asked:
                            (
                                thumb,
                                date,
                                title,
                            ) = await scraper.get_blog_detail_metadata(row["id"])
                    except Exception as e:
                        logger.debug(
                            "detail_metadata_failed",
                            blog_id=row["id"],
                            error_type=type(e).__name__,
                        )
                        thumb = date = title = None
                    if asked.skipped or asked.unreached:
                        return
                    row["detail_tries"] = _count(row.get("detail_tries")) + 1
                    if date is not None or thumb:
                        row.update(_found_details(row, date, title, thumb))

                again = [
                    row
                    for row in met
                    if has_post_pages
                    and _count(row.get("detail_tries")) < PENDING_MAX_ATTEMPTS
                    and not _is_stopped(cancel_event)
                ]
                await asyncio.gather(
                    *[complete(row) for row in again[:PENDING_RETRIES_PER_SYNC]]
                )

                # Batch detail fetches for entries missing thumbnails
                if needs_detail:
                    not_asked: set[int] = set()

                    async def fetch_detail(idx: int, blog: dict):
                        try:
                            with _watch_requests() as asked:
                                (
                                    detail_thumb,
                                    detail_date,
                                    detail_title,
                                ) = await scraper.get_blog_detail_metadata(blog["id"])
                            if asked.skipped:
                                not_asked.add(idx)
                            blog["asked"] = not asked.failed
                            if detail_thumb:
                                blog["thumbnail"] = detail_thumb
                            if detail_date:
                                blog["published_at"] = detail_date
                                blog["dated"] = True
                            if detail_title:
                                blog["title"] = detail_title
                        except Exception as e:
                            logger.debug(
                                "detail_metadata_failed",
                                blog_id=blog["id"],
                                error_type=type(e).__name__,
                            )

                    await asyncio.gather(
                        *[fetch_detail(idx, blog) for idx, blog in needs_detail]
                    )
                    if not_asked:
                        # The run ended first. A row without its details would
                        # never get them, so these posts are read again later.
                        if not read_all:
                            raise _RequestsEnded
                        new_entries = [
                            blog
                            for idx, blog in enumerate(new_entries)
                            if idx not in not_asked
                        ]
                        scan_error = scan_error or _RequestsEnded()

                for blog_data in new_entries:
                    pub_at = blog_data["published_at"]
                    if isinstance(pub_at, datetime):
                        stored = pub_at.isoformat()
                    elif isinstance(pub_at, str) and _parse_published(pub_at):
                        stored = pub_at
                    else:
                        # Never persist an unknown date: every reader and the
                        # cursor need one (security audit 2026-11-13).
                        skipped_dates += 1
                        if blog_data["id"] not in {p["id"] for p in pending}:
                            pending.append(
                                {
                                    "id": blog_data["id"],
                                    "first_seen": now.isoformat(),
                                    "attempts": 0,
                                    "title": _text(blog_data["title"]),
                                    "url": _text(blog_data["url"]),
                                    "thumbnail": _thumbnail(blog_data["thumbnail"]),
                                }
                            )
                        continue
                    index["members"][member_id]["blogs"].append(
                        {
                            "id": blog_data["id"],
                            "title": _text(blog_data["title"]),
                            "published_at": stored,
                            "url": _text(blog_data["url"]),
                            "thumbnail": _thumbnail(blog_data["thumbnail"]),
                            **(
                                {}
                                if blog_data.get("dated")
                                else _listed_marks(
                                    service,
                                    stored,
                                    blog_data["thumbnail"],
                                    asked=blog_data.get("asked") is True,
                                )
                            ),
                        }
                    )

                if len(pending) > PENDING_DATES_MAX:
                    dropped["cap"] = len(pending) - PENDING_DATES_MAX
                    pending = pending[-PENDING_DATES_MAX:]
                if pending or "pending_dates" in member_row:
                    member_row["pending_dates"] = pending
                for reason, count in dropped.items():
                    pending_dropped[reason] = pending_dropped.get(reason, 0) + count
                _show_member_with_posts(member_id, member_row)

                if read_all:
                    # Without an error the list may still have ended early (a
                    # page that could not be read looks like its end): a history
                    # known to be incomplete is whole only when the read came to
                    # her oldest stored post, or ended twice at the same post.
                    whole = (
                        scan_error is None
                        and bool(given)
                        and bool(member_row["blogs"])
                        and (
                            not owes_history
                            or oldest_date is None
                            or oldest_id in given
                            or (reached is not None and reached <= oldest_date)
                            or member_row.get("history_end") == last_given
                        )
                    )
                    if whole:
                        member_row[LIST_CHECK_KEY] = {"done": True}
                        if "history_incomplete" in member_row:
                            # Stored as False, not removed: the merge on save
                            # would bring the old True back.
                            member_row["history_incomplete"] = False
                            member_row["history_failures"] = 0
                            member_row["history_tried_at"] = now.isoformat()
                    elif (
                        not has_post_pages
                        and scan_error is None
                        and given
                        and not member_row["blogs"]
                        and len(given) < NOGIZAKA_LIST_PAGE
                    ):
                        # Only undated posts, all on one page: nothing is owed, and
                        # reading that page again costs what any look costs.
                        logger.info(
                            "blog_history_undated", service=service, given=len(given)
                        )
                    elif given or (
                        stored_count and not isinstance(scan_error, _RequestsEnded)
                    ):
                        # Keep what was read; the whole list is read again after
                        # the pause.
                        failures = member_row.get("history_failures")
                        member_row["history_incomplete"] = True
                        member_row["history_failures"] = (
                            failures if isinstance(failures, int) else 0
                        ) + 1
                        member_row["history_tried_at"] = now.isoformat()
                        if scan_error is None and last_given is not None:
                            member_row["history_end"] = last_given
                        if member_row["blogs"]:
                            cut_short += 1
                        logger.warning(
                            "blog_history_incomplete",
                            service=service,
                            stored=len(member_row["blogs"]),
                            given=len(given),
                            failures=member_row["history_failures"],
                        )
                if scan_error is not None:
                    raise scan_error
                if stored_count and LIST_CHECK_KEY not in member_row:
                    # Stored by a version that could stop after five list pages,
                    # which left no trace: her list is read through once.
                    member_row[LIST_CHECK_KEY] = {"done": False, "page": 0}
                    checks_due += 1

            # Run all member syncs concurrently with semaphore limit
            # One member's failure must not abort the others or the index save.
            results = await asyncio.gather(
                *[
                    sync_member(member_id, member_name)
                    for member_id, member_name in members.items()
                ],
                return_exceptions=True,
            )
            failed_members = 0
            for result in results:
                if isinstance(result, BaseException):
                    failed_members += 1
                    if isinstance(result, _RequestsEnded):
                        continue  # counted by the run
                    logger.warning(
                        "blog_member_sync_failed",
                        service=service,
                        **_failure_codes(result),
                    )
            if failed_members:
                logger.warning(
                    "blog_sync_members_failed", service=service, count=failed_members
                )
            for reason, count in pending_dropped.items():
                logger.warning(
                    "blog_pending_dropped", service=service, reason=reason, count=count
                )
            if checks_due:
                logger.info("blog_list_checks_due", service=service, count=checks_due)
            if stopped_undated:
                logger.warning(
                    "blog_list_stopped_undated",
                    service=service,
                    members=stopped_undated,
                    rows=undated_rows,
                )
            if shown_again:
                logger.info(
                    "blog_posts_shown_again",
                    service=service,
                    count=shown_again,
                    where="sync",
                )
            if pending_resolved:
                logger.info(
                    "blog_pending_resolved", service=service, count=pending_resolved
                )
            if skipped_dates:
                logger.warning(
                    "blog_entry_skipped",
                    service=service,
                    reason="unparsed_date",
                    count=skipped_dates,
                )
            if rejected_blogs:
                logger.warning(
                    "blog_remote_rejected",
                    service=service,
                    kind="blog",
                    count=rejected_blogs,
                )

        # SD-BE-SVC-05: a cancelled run must not write its stale snapshot back —
        # doing so after a newer run's save can roll the index backwards.
        if cancel_event and cancel_event.is_set():
            logger.info(
                "Blog metadata sync cancelled; skipping index save", service=service
            )
            return index

        if not members:
            # No group is without members: the list answer was bad or unreadable.
            logger.warning("blog_sync_no_members", service=service)
            index["sync_failed_reason"] = "no_members"
        if run.ended:
            index["sync_failed_reason"] = "stand_down"
        index[RUN_FINISHED_KEY] = not run.ended
        if run.ended or failed_members == len(members):
            # Leave last_sync alone and flag the failure for the caller. The
            # stored index changes only by what a cut history did give and the
            # time of that try, so the pages are not read again at once, and by
            # the members read before the site was stood down. The saves made
            # while listing are apart from this.
            if cut_short or failed_members < len(members):
                await self.save_blog_index(service, index)
            elif not run.ended:
                await asyncio.to_thread(_mark_listing, service, index_path, True)
            index["sync_failed"] = True
            return index

        from datetime import datetime, timezone

        index["last_sync"] = datetime.now(timezone.utc).isoformat()
        await self.save_blog_index(service, index)
        return index

    # =========================================================================
    # Stage 2: Content download (with queue)
    # =========================================================================

    def build_download_queue(
        self,
        service: str,
        index: dict,
        skip_cached: bool = True,
        cancel_event: Optional[threading.Event] = None,
    ) -> list[BlogDownloadItem]:
        """
        Build a queue of blogs to download based on index.

        Args:
            service: Service name.
            index: Blog index dict.
            skip_cached: If True, skip blogs that are fully backed up. One
                whose blog.json is damaged is queued like a missing one; one
                that only lacks photos due for another try is queued with
                ``images_only``. A post whose download failed, or that its
                member's list did not give, is left out while it is on hold
                (``_is_post_on_hold``).
            cancel_event: Once set, the rest of the index is not looked at.

        Returns:
            List of BlogDownloadItem for blogs that need downloading: new posts,
            then photo retries, then posts whose download failed before (the
            fewest ``failures`` first).

        Blocking. Each blog.json is read once; what was found is kept in the
        ``media_meta`` store, so later backups only look at its time and size.
        """
        queue: list[BlogDownloadItem] = []
        # Resolved once: it reads settings.json, too slow to repeat per blog.
        base = self.get_blogs_base_path(service)
        rejected = 0
        repairs = {"damaged": 0, "photos": 0}
        on_hold = 0
        now = datetime.now(timezone.utc)
        known = _load_checked(base) if skip_cached else {}
        checked: dict[str, list] = {}

        for member_id, member_data in index.get("members", {}).items():
            # Skip members whose blogs are all removed (e.g., graduated)
            if member_data.get("blogs_removed"):
                continue

            member_name = member_data.get("name", "")

            for blog in _readable_blogs(
                service, "download_queue", member_data.get("blogs", [])
            ):
                if _is_stopped(cancel_event):
                    break
                # Skip individually removed blogs
                if blog.get("removed"):
                    continue

                blog_id = blog["id"]
                date = blog_date(blog["published_at"])
                try:
                    cache_path = _blog_folder(base, member_name, blog_id, date)
                except UnsafePath:
                    rejected += 1
                    continue

                reason: Optional[str] = "missing"
                if skip_cached:
                    key = f"{member_id}/{cache_path.name}"
                    reason, record = _download_reason(
                        cache_path, known.get(key), now.timestamp()
                    )
                    if record is not None:
                        checked[key] = record
                if reason is None:
                    continue
                if reason != "photos" and skip_cached and _is_post_on_hold(blog, now):
                    on_hold += 1
                    continue
                if reason in repairs:
                    repairs[reason] += 1

                queue.append(
                    BlogDownloadItem(
                        blog_id=blog_id,
                        member_id=member_id,
                        member_name=member_name,
                        title=_text(blog.get("title")),
                        published_at=blog["published_at"],
                        url=_text(blog.get("url")),
                        cache_path=cache_path,
                        service=service,
                        images_only=reason == "photos",
                        failures=_post_failures(blog),
                        row=blog,
                    )
                )

        if skip_cached:
            if _is_stopped(cancel_event):
                checked = {**known, **checked}  # not everything was looked at
            if checked != known:
                _save_checked(base, checked)
        # New posts first: if the run ends early, it was spent on them.
        # Posts that failed before come last, as they may use up what is left.
        queue.sort(key=lambda item: (item.failures, item.images_only))
        if any(repairs.values()):
            logger.info("blog_repairs_queued", service=service, **repairs)
        if on_hold:
            logger.info("blog_retries_on_hold", service=service, count=on_hold)
        if rejected:
            logger.warning(
                "blog_path_rejected",
                service=service,
                where="download_queue",
                count=rejected,
            )
        return queue

    async def download_blog_content(
        self,
        service: str,
        download_images: bool = True,
        progress_callback=None,
        cancel_event: Optional[threading.Event] = None,
        *,
        run: Optional[_BlogRun] = None,
    ) -> dict:
        """
        Stage 2: Download full blog content and optionally images.

        Uses a queue-based approach with concurrent downloads:
        - Concurrency is managed by the global AdaptivePool

        Nogizaka's list pages hold the full posts, so there each member's list
        is read once and gives all her queued posts. Once ``run`` has ended (or
        when the site is stood down) no further request leaves: posts not
        reached count as ``skipped``, and a post whose page had arrived is
        stored with its photos still to ask for.

        Args:
            service: Service name.
            download_images: If True, also download images for each blog.
            progress_callback: Optional callback for progress updates.
            cancel_event: Set to stop. Read again once a post gets its slot and
                between its downloads: queued posts are then not fetched, and a
                post in progress is dropped without a blog.json.
            run: The backup's request budget; without one the download has its
                own.

        Returns:
            Stats dict with download results.
        """
        validate_service(service)
        if run is not None:
            return await self._download_content(
                service, run, download_images, progress_callback, cancel_event
            )
        run = await self._begin_run(service)
        stats = await self._download_content(
            service, run, download_images, progress_callback, cancel_event
        )
        await run.finish(completed=not _is_stopped(cancel_event))
        return stats

    async def _download_content(
        self,
        service: str,
        run: _BlogRun,
        download_images: bool,
        progress_callback,
        cancel_event: Optional[threading.Event],
    ) -> dict:
        """:meth:`download_blog_content` within ``run``."""
        group = get_service_enum(service)

        # The loaded index is shared with every reader; this one is changed.
        index = await asyncio.to_thread(
            copy.deepcopy, await self.load_blog_index(service)
        )

        nothing = {
            "total": 0,
            "downloaded": 0,
            "skipped": 0,
            "failed": 0,
            "removed": 0,
        }
        if index.get("unreadable"):
            logger.warning(
                "blog_download_skipped", service=service, reason="index_unreadable"
            )
            return nothing

        # Only a listing run sets it: a save from this copy keeps the one on disk.
        index.pop(RUN_FINISHED_KEY, None)
        await self._complete_rows(service, index)
        reviewed = await self._review_hidden_members(service, run, index, cancel_event)

        # Build download queue
        queue = await asyncio.to_thread(
            self.build_download_queue,
            service,
            index,
            skip_cached=True,
            cancel_event=cancel_event,
        )

        if not queue:
            if reviewed and not _is_stopped(cancel_event):
                await self.save_blog_index(service, index)
            if progress_callback:
                await progress_callback("All blogs already cached")
            return nothing

        if cancel_event and cancel_event.is_set():
            return nothing

        # Determine concurrency based on how many are already cached
        stats = {
            "total": len(queue),
            "downloaded": 0,
            "skipped": 0,
            "failed": 0,
            "removed": 0,
        }
        completed = 0

        connector = aiohttp.TCPConnector(limit=REQUESTS_AT_ONCE)
        # Bound total in-flight image downloads across all blogs.
        # With blog_sem=5, at most 5 blogs download concurrently;
        # image_sem further caps total image fetches sharing the
        # 10-connection TCPConnector.
        image_sem = asyncio.Semaphore(20)
        # Limit concurrent blog downloads to prevent mass TimeoutError.
        # Without this, asyncio.gather queues ALL blogs at once; requests
        # waiting in the connector queue still count against aiohttp's
        # total timeout (default 300s), causing timeout storms.
        blog_sem = asyncio.Semaphore(5)
        async with aiohttp.ClientSession(connector=connector) as session:
            scraper = get_scraper(group, run.session(session))
            photo_session = run.session(session, photos=True)

            def skip(count: int) -> None:
                stats["skipped"] += count
                run.skipped += count

            async def download_one(item: BlogDownloadItem, entry=None):
                """One post, in the slot its caller holds."""
                nonlocal completed
                completed += 1
                if progress_callback:
                    await progress_callback(
                        f"Downloading {item.member_name} ({completed}/{len(queue)})"
                    )

                try:
                    with _watch_requests() as asked:
                        await self._download_single_blog(
                            photo_session,
                            scraper,
                            item,
                            download_images,
                            image_sem,
                            cancel_event,
                            entry=entry,
                        )
                    stats["downloaded"] += 1
                    self._note_post_result(index, item, "stored")
                except _DownloadStopped:
                    return
                except _RequestsEnded:
                    stats["skipped"] += 1  # the gate has counted it
                except BlogGoneError:
                    # 404/410: counted, asked again later, then hidden.
                    self._note_post_result(index, item, "gone")
                    stats["removed"] += 1
                except Exception as e:
                    logger.warning(
                        "blog_download_failed",
                        service=service,
                        blog_id=item.blog_id,
                        **_failure_codes(e),
                    )
                    stats["failed"] += 1
                    if not asked.unreached:  # else it says nothing about the post
                        self._note_post_result(index, item, "failed")
                    if not asked.failed:
                        # The page came but could not be used (or stored): the
                        # gate saw a good answer, so it is counted here.
                        await run.note_failure(type(e).__name__)

            # Posts that failed before, with the list's entry if one was read.
            later: list[tuple[BlogDownloadItem, Any]] = []

            async def download_or_put_off(item: BlogDownloadItem, entry=None):
                if item.failures:
                    later.append((item, entry))
                else:
                    await download_one(item, entry)

            async def download_item(item: BlogDownloadItem, entry=None):
                async with blog_sem:
                    # Read here, not before the wait: every item starts at once
                    # and then queues for a slot.
                    if _is_stopped(cancel_event):
                        return
                    if run.ended:
                        skip(1)
                        return
                    await download_one(item, entry)

            async def download_listed(member_id: str, items: list[BlogDownloadItem]):
                """All queued posts of a member from one read of her list."""
                async with blog_sem:
                    if _is_stopped(cancel_event):
                        return
                    if run.ended:
                        skip(len(items))
                        return
                    missing, left_out = await self._download_from_list(
                        scraper,
                        member_id,
                        items,
                        index,
                        download_or_put_off,
                        cancel_event,
                    )
                    for key, count in left_out.items():
                        stats[key] += count
                    if run.ended:
                        skip(missing)
                    else:
                        stats["failed"] += missing

            singles = queue
            listed: dict[str, list[BlogDownloadItem]] = {}
            if group is Group.NOGIZAKA46:
                singles = [i for i in queue if i.images_only]
                for item in queue:
                    if not item.images_only:
                        listed.setdefault(item.member_id, []).append(item)
            later.extend((item, None) for item in singles if item.failures)
            await asyncio.gather(
                *[download_listed(mid, items) for mid, items in listed.items()],
                *[download_item(item) for item in singles if not item.failures],
            )
            # Only now: they must not use up the run before a post that is fine.
            later.sort(key=lambda pair: pair[0].failures)
            await asyncio.gather(*[download_item(i, entry) for i, entry in later])

        # Auto-promote: if ALL blogs of a member are now removed, set member-level flag
        # This avoids iterating hundreds of removed entries on future syncs
        self._promote_fully_removed_members(index)

        # SD-BE-SVC-05: skip the final save on cancel so a cancelled run can't
        # write its stale snapshot after a newer run's save (rolling it back).
        if cancel_event and cancel_event.is_set():
            logger.info(
                "Blog content download cancelled; skipping index save",
                service=service,
                total=stats["total"],
                downloaded=stats["downloaded"],
            )
            return stats

        index["last_download"] = datetime.now(timezone.utc).isoformat()
        await self.save_blog_index(service, index)

        if stats["removed"] > 0:
            logger.info("blog_posts_gone", service=service, count=stats["removed"])

        logger.info(
            "Blog content download complete",
            total=stats["total"],
            downloaded=stats["downloaded"],
            removed=stats["removed"],
            failed=stats["failed"],
        )
        return stats

    async def _download_from_list(
        self,
        scraper,
        member_id: str,
        items: list[BlogDownloadItem],
        index: dict,
        download_one,
        cancel_event: Optional[threading.Event],
    ) -> tuple[int, dict[str, int]]:
        """Download a member's queued posts from one walk of her full-content list.

        ``scraper.get_blogs`` gives the full posts, newest first; the walk ends
        with the last queued post or a day past the oldest one's date. Returns
        how many posts it did not give, and how many it named but had to leave
        out: ``failed`` (refused or unreadable, a passing failure) and
        ``removed`` (gone). When it read anything at all, or the first page
        answered but was unreadable, those it did not give are put on hold in
        ``index`` (``LIST_WALK_PAUSES``), so the walk is not repeated by every
        backup; it also counts as a miss (``POST_MAX_MISSES``) for one the walk
        went past, and for all when it came to the list's end. A walk whose
        first page was refused or not reached cost one request and one the gate
        ended was not the posts' fault: neither holds anything back.
        """
        wanted = {item.blog_id: item for item in items}
        margin = timedelta(days=1)
        end = min(_published_key(i.published_at) for i in items) - margin
        reached: Optional[datetime] = None  # the oldest date the walk came to
        read_any = False
        at_end = False
        asked = _RequestLog()
        skipped: list[SkippedPost] = []  # pysaka adds to it during the walk
        reasons: dict[str, int] = {}
        left_out = {"failed": 0, "removed": 0}

        def take_skipped() -> None:
            for post in skipped:
                reasons[post.reason] = reasons.get(post.reason, 0) + 1
                item = wanted.pop(post.id, None)
                if item is None:
                    continue
                gone = post.reason == "gone"
                left_out["removed" if gone else "failed"] += 1
                self._note_post_result(index, item, "gone" if gone else "left_out")
            skipped.clear()

        pages = scraper.get_blogs(member_id, skipped=skipped)
        try:
            with _watch_requests() as asked:
                async for entry in pages:
                    if _is_stopped(cancel_event):
                        return 0, left_out
                    read_any = True
                    take_skipped()
                    if isinstance(entry.published_at, datetime):
                        reached = min(reached or entry.published_at, entry.published_at)
                    item = wanted.pop(entry.id, None)
                    if item is not None:
                        await download_one(item, entry)
                    if not wanted or (reached is not None and reached < end):
                        break
                else:
                    at_end = not asked.failed and not asked.skipped
        except _RequestsEnded:
            asked.skipped = True
        except Exception as e:
            # Such an answer used to look like the list's end, which held the posts.
            read_any = read_any or (
                isinstance(e, BlogListError) and e.reason == "unreadable"
            )
            logger.warning(
                "blog_list_read_failed",
                service=items[0].service,
                **_failure_codes(e),
            )
        finally:
            await _close_pages(pages)
        take_skipped()
        if reasons:
            logger.warning(
                "blog_list_posts_left_out",
                service=items[0].service,
                queued=sum(left_out.values()),
                **reasons,
            )
        if _is_stopped(cancel_event) or not wanted:
            return 0, left_out
        passed = 0
        for item in wanted.values():
            gone_by = (
                reached is not None
                and reached < _published_key(item.published_at) - margin
            )
            passed += gone_by
            if gone_by or at_end:
                self._note_post_result(index, item, "missed")
            elif read_any and not asked.skipped:
                self._note_post_result(index, item, "not_reached")
        logger.warning(
            "blog_posts_not_listed",
            service=items[0].service,
            count=len(wanted),
            passed=passed,
        )
        return len(wanted), left_out

    def _note_post_result(
        self, index: dict, item: BlogDownloadItem, result: str
    ) -> None:
        """Record on a post's index row what ``_is_post_on_hold`` goes by.

        ``result``: ``stored``, ``failed`` (its download), ``gone`` (its page
        answered 404 or 410; the last of ``GONE_ANSWERS_TO_HIDE`` such answers
        hides it), ``left_out`` (its member's list names it, but it could not be
        read: a failure that also waits like a walk), ``missed`` (its member's
        list does not have it) or ``not_reached`` (the list was cut).
        """
        rows = index.get("members", {}).get(item.member_id, {}).get("blogs", [])
        row = next((b for b in rows if b.get("id") == item.blog_id), None)
        if row is None:
            return
        now = datetime.now(timezone.utc).isoformat()
        if result == "stored":
            row.update(item.details)
            # Kept as empty values: the merge on save would bring old ones back.
            if "failed_at" in row:
                row["failed_at"], row["failures"] = None, 0
            if "list_tried_at" in row:
                row["list_tried_at"], row["list_misses"] = None, 0
                row["list_waits"] = 0
            if "gone_count" in row:
                _show_post(row, datetime.now(timezone.utc))
        elif result == "gone":
            row["gone_at"], row["gone_count"] = now, _count(row.get("gone_count")) + 1
            hidden = row["gone_count"] >= GONE_ANSWERS_TO_HIDE
            if hidden:
                self._mark_blog_removed(index, item.member_id, item.blog_id)
            logger.info(
                "blog_post_gone",
                service=item.service,
                blog_id=item.blog_id,
                answers=row["gone_count"],
                hidden=hidden,
            )
        elif result in ("failed", "left_out"):
            row["failed_at"], row["failures"] = now, _post_failures(row) + 1
            if result == "left_out":
                row["list_tried_at"] = now
                row["list_waits"] = _count(row.get("list_waits")) + 1
        else:
            misses = row.get("list_misses")
            row["list_tried_at"] = now
            row["list_misses"] = (misses if isinstance(misses, int) else 0) + int(
                result == "missed"
            )
            if result == "not_reached":
                row["list_waits"] = _count(row.get("list_waits")) + 1

    async def _review_hidden_members(
        self,
        service: str,
        run: _BlogRun,
        index: dict,
        cancel_event: Optional[threading.Event],
    ) -> int:
        """Look again at members with ``blogs_removed``; returns how many rows changed.

        Each at most every ``GONE_REVIEW_PAUSE`` (at once when an earlier version
        set the flag without a time) and ``GONE_REVIEWS_PER_RUN`` per run, with
        one request: her newest post's page, or on Nogizaka, where no page tells,
        the first page of her list. When the site has it, she and all her posts
        are shown again. A list (``BlogListError``) or a post's page
        (``BlogDetailError``) that was refused or could not be read is no look:
        it ends the looks of this backup, and she is asked for again after
        ``REVIEW_RETRY_PAUSE``. A list or page lost to the network ends them too,
        without that pause. ``index`` is changed, not saved.
        """
        now = datetime.now(timezone.utc)
        due = [
            (member_id, posts)
            for member_id, row in index.get("members", {}).items()
            if row.get("blogs_removed")
            and not _is_within(row.get("blogs_removed_at"), GONE_REVIEW_PAUSE, now)
            and not _is_within(row.get("review_tried_at"), REVIEW_RETRY_PAUSE, now)
            and (posts := _readable_blogs(service, "review", row.get("blogs", [])))
        ][:GONE_REVIEWS_PER_RUN]
        if not due:
            return 0
        group = get_service_enum(service)
        reviewed = shown = put_off = 0
        async with aiohttp.ClientSession(
            connector=aiohttp.TCPConnector(limit=1)
        ) as session:
            scraper = get_scraper(group, run.session(session))
            for member_id, posts in due:
                if run.ended or _is_stopped(cancel_event):
                    break
                row = index["members"][member_id]
                newest = max(posts, key=lambda b: _published_key(b["published_at"]))
                asked = _RequestLog()
                there = False
                try:
                    with _watch_requests() as asked:
                        if group is Group.NOGIZAKA46:
                            known = {b["id"] for b in posts}
                            pages = scraper.get_blogs_metadata(
                                member_id, max_pages=1, member_name=row.get("name")
                            )
                            try:
                                async for entry in pages:
                                    if entry.id in known:
                                        there = True
                                        break
                            finally:
                                await _close_pages(pages)
                        else:
                            await scraper.get_blog_detail(
                                newest["id"], member_id=member_id
                            )
                            there = True
                except BlogGoneError:
                    pass
                except _RequestsEnded:
                    break
                except (BlogListError, BlogDetailError) as e:
                    if e.reason != "network":
                        row["review_tried_at"] = now.isoformat()
                        put_off = 1
                    logger.info(
                        "blog_member_review_put_off",
                        service=service,
                        **_failure_codes(e),
                    )
                    break
                except Exception as e:
                    logger.info(
                        "blog_member_review_failed",
                        service=service,
                        **_failure_codes(e),
                    )
                if asked.skipped or (asked.failed and not asked.gone):
                    break  # it says nothing about her posts: a later backup asks
                reviewed += 1
                row["blogs_removed_at"] = now.isoformat()
                if there:
                    shown += 1
                    row["blogs_removed"] = False
                    for blog in row["blogs"]:
                        if isinstance(blog, dict):
                            _show_post(blog, now)
        logger.info(
            "blog_hidden_members_reviewed",
            service=service,
            count=reviewed,
            shown=shown,
        )
        return reviewed + put_off

    def _mark_blog_removed(self, index: dict, member_id: str, blog_id: str):
        """Mark a blog as permanently removed in the index."""
        member_data = index.get("members", {}).get(member_id, {})
        for blog in member_data.get("blogs", []):
            if blog["id"] == blog_id:
                blog["removed"] = True
                break

    def _promote_fully_removed_members(self, index: dict):
        """Set member-level blogs_removed flag when all blogs are removed, and
        take it back when one is not.

        This avoids iterating hundreds of individual blog entries on future syncs.
        """
        for member_id, member_data in index.get("members", {}).items():
            if member_data.get("blogs_removed"):
                _show_member_with_posts(member_id, member_data)
                continue  # Already promoted
            blogs = member_data.get("blogs", [])
            if blogs and all(b.get("removed") for b in blogs):
                member_data["blogs_removed"] = True
                member_data["blogs_removed_at"] = datetime.now(timezone.utc).isoformat()
                logger.info(
                    "All blogs removed for member",
                    member_id=member_id,
                    blog_count=len(blogs),
                )

    async def _download_single_blog(
        self,
        session: aiohttp.ClientSession,
        scraper,
        item: BlogDownloadItem,
        download_images: bool,
        image_sem: Optional[asyncio.Semaphore] = None,
        cancel_event: Optional[threading.Event] = None,
        *,
        entry=None,
    ):
        """Download a single blog's content and optionally images.

        An ``images_only`` item keeps its stored text and fetches only the
        photos it still owes; the post's page is not read again.

        Args:
            session: Fetches the photos; a run gives its gated photo session.
            image_sem: Semaphore bounding concurrent image downloads across
                       the entire batch.  None for single-blog on-demand fetches.
            cancel_event: Read between the post's downloads; once set, raises
                       ``_DownloadStopped`` and writes no blog.json.
            entry: The full post when the caller already has it (Nogizaka's
                       list); otherwise its page is fetched.
        """
        if item.images_only and download_images:
            stored = await asyncio.to_thread(
                _load_cached_blog, item.cache_path, item.service
            )
            if stored is not None:
                await self._download_owed_images(
                    session,
                    item,
                    stored,
                    _owed_images(stored, time.time()),
                    image_sem,
                    cancel_event,
                )
                return

        if entry is None:
            # Pass member_id for faster lookups (important for Nogizaka old blogs)
            entry = await scraper.get_blog_detail(
                item.blog_id, member_id=item.member_id
            )
        if _is_stopped(cancel_event):
            raise _DownloadStopped
        item.details = _found_details(
            item.row,
            getattr(entry, "published_at", None),
            getattr(entry, "title", None),
            entry.images[0] if entry.images else None,
        )

        # Download images if requested
        images_result = []
        if download_images and entry.images:
            images_result = await self._download_images(
                session,
                entry.images,
                item.cache_path / "images",
                image_sem,
                cancel_event=cancel_event,
            )
            if _is_stopped(cancel_event):
                raise _DownloadStopped
        else:
            images_result = [
                {"original_url": img, "local_path": None} for img in entry.images
            ]

        # Metadata from index (single source of truth), content from scraper
        content = _build_blog_content(
            blog_id=item.blog_id,
            member_name=item.member_name,
            title=item.details.get("title", item.title),
            published_at=item.details.get("published_at", item.published_at),
            url=item.url,
            html=entry.content,
            images=images_result,
        )
        if item.row.get("date_only") is True:
            content["meta"]["date_only"] = "published_at" not in item.details
        if download_images:
            self._note_owed_images(item, content)
        await self._store_blog_json(item, content)

    def _note_owed_images(self, item: BlogDownloadItem, content: dict) -> None:
        """Record in ``content`` how many photos later backups may still ask for."""
        owed = sum(1 for img in content["images"] if _may_retry(img))
        content[IMAGES_PENDING_KEY] = owed
        if owed:
            logger.info(
                "blog_images_owed",
                service=item.service,
                blog_id=item.blog_id,
                count=owed,
            )

    async def _download_owed_images(
        self,
        session: aiohttp.ClientSession,
        item: BlogDownloadItem,
        stored: dict,
        owed: list[int],
        image_sem: Optional[asyncio.Semaphore] = None,
        cancel_event: Optional[threading.Event] = None,
        *,
        by_user: bool = False,
    ) -> None:
        """Fetch the photos at ``owed`` of ``stored``; keep everything else in the file.

        ``by_user``: a failed try is not counted (``PHOTO_MAX_TRIES`` is for
        backups).

        The result goes into the file as it is after the fetch, so a photo
        another run stored meanwhile is not lost, and a post cleared meanwhile
        is not written back. ``blog.json`` is written only when it changes.
        """
        slots = _image_slots(stored)
        fetched = await self._download_images(
            session,
            [slots[i]["original_url"] for i in owed],
            item.cache_path / "images",
            image_sem,
            positions=owed,
            cancel_event=cancel_event,
        )
        if _is_stopped(cancel_event):
            raise _DownloadStopped
        current = await asyncio.to_thread(
            _load_cached_blog, item.cache_path, item.service
        )
        if current is None:
            logger.info(
                "blog_photo_repair_dropped", service=item.service, reason="post_gone"
            )
            return
        unmarked = IMAGES_PENDING_KEY not in current
        images = list(_image_slots(current))
        for i, slot in zip(owed, fetched):
            if i >= len(images) or not _is_gap(images[i]):
                continue
            if images[i]["original_url"] != slots[i]["original_url"]:
                continue
            tries = _photo_tries(images[i])
            if slot.get("retry") is True:
                if by_user or slot["tries"] == 0:  # not counted, or not asked for
                    if unmarked:
                        images[i] = {**images[i], "retry": True, "tries": 0}
                else:
                    images[i] = {**slot, "tries": tries + 1}
            else:
                images[i] = slot
        content = {**current, "images": images}
        self._note_owed_images(item, content)
        if content != current:
            await self._store_blog_json(item, content)

    def _queue_photo_repair(self, item: BlogDownloadItem) -> None:
        """Ask once more for the missing photos of a post the user opened.

        In the background, so the post opens at once; one pass per post at a
        time, and the next one no sooner than ``PHOTO_REOPEN_PAUSE`` after it.
        """
        key = str(item.cache_path)
        running = _photo_repairs.get(key)
        if is_shutting_down() or (running is not None and not running.done()):
            return
        now, pause = time.time(), PHOTO_REOPEN_PAUSE.total_seconds()
        if 0 <= now - _photo_repaired_at.get(key, 0.0) < pause:
            logger.info(
                "blog_requests_skipped",
                service=item.service,
                reason="reopened_soon",
                skipped=1,
            )
            return
        for old in [k for k, at in _photo_repaired_at.items() if now - at >= pause]:
            del _photo_repaired_at[old]
        _photo_repaired_at[key] = now
        task = track_background_task(
            self._repair_photos(item), name="blog_photo_repair"
        )
        _photo_repairs[key] = task

        def _forget(done: asyncio.Task) -> None:
            if _photo_repairs.get(key) is done:
                del _photo_repairs[key]

        task.add_done_callback(_forget)

    async def _repair_photos(self, item: BlogDownloadItem) -> None:
        """Fetch every missing photo of one stored post that was not refused for good.

        ``PHOTO_REPAIR_PARALLEL`` at a time; the first 429 or 503, or
        ``FAILURES_IN_A_ROW`` other failures, end the pass.
        """
        try:
            stored = await asyncio.to_thread(
                _load_cached_blog, item.cache_path, item.service
            )
            owed = _owed_images(stored) if stored is not None else []
            if stored is None or not owed:
                return
            run = await self._begin_run(str(item.service), by_user=True)
            connector = aiohttp.TCPConnector(limit=PHOTO_REPAIR_PARALLEL)
            async with aiohttp.ClientSession(connector=connector) as session:
                await self._download_owed_images(
                    run.session(session, photos=True),
                    item,
                    stored,
                    owed,
                    asyncio.Semaphore(PHOTO_REPAIR_PARALLEL),
                    by_user=True,
                )
            await run.finish()
        except Exception as e:
            logger.warning(
                "blog_photo_repair_failed",
                service=item.service,
                error_type=type(e).__name__,
            )

    async def _store_blog_json(self, item: BlogDownloadItem, content: dict) -> None:
        """Write a post's ``blog.json`` and mark the listings built from it stale."""
        # Written atomically and LAST (after images), so blog.json is the
        # all-or-nothing completion marker the resume check keys on.
        await self._atomic_write(
            item.cache_path / "blog.json",
            json.dumps(content, ensure_ascii=False, indent=2),
        )
        # The persisted gallery listing keys on this folder's mtime, which
        # FAT/exFAT (an external archive drive) do not move when entries change.
        await asyncio.to_thread(_bump_folder_mtime, item.cache_path)
        # Every blog write ends here (backup, on-demand fetch): the photo
        # gallery listings are stale even if the index is never saved after it
        # (a cancelled backup run). Only this blog's service is stale (N3).
        invalidate_gallery(item.service)

    async def _download_images(
        self,
        session: aiohttp.ClientSession,
        image_urls: list[str],
        images_dir: Path,
        semaphore: Optional[asyncio.Semaphore] = None,
        *,
        positions: Optional[list[int]] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> list[dict]:
        """Download images concurrently with bounded concurrency.

        Each file is named ``img_<n>`` plus ``_blog_image_ext`` of its URL;
        ``n`` is the image's place in ``image_urls``, or its entry in
        ``positions`` (the place in the post) when that is given, which makes
        this a retry of a stored post's gaps.

        Args:
            semaphore: Limits total in-flight image downloads across all
                       blogs in a batch.  When provided, ``session.get``
                       is only called after acquiring the semaphore, so
                       the aiohttp timeout clock does not start while
                       waiting.  None for unbounded (single-blog fetches).
            cancel_event: Once set, images not yet started are not fetched.

        Fetches go through ``remote_images.fetch_official_image``; an off-list
        or oversized image is not archived (``blog_image_refused``,
        ``reason``) and the reader keeps its remote URL. A slot whose failure
        may pass (a timeout, a connection or write error, HTTP 408, 429 or 5xx)
        also carries ``retry: True``, ``tries`` and ``tried_at``; a final refusal
        does not. One the run's gate did not let out has ``retry: True`` and
        ``tries: 0``. Outside a retry, a file an earlier download left under the
        same name is kept when the fetch fails.
        """
        results: list[dict] = [None] * len(image_urls)  # type: ignore

        async def download_image(idx: int, img_url: str):
            number = positions[idx] if positions is not None else idx
            local_name = f"img_{number}{_blog_image_ext(img_url)}"
            local_path = images_dir / local_name

            async def _fetch_image():
                if _is_stopped(cancel_event):
                    results[idx] = _photo_gap(img_url)
                    return
                try:
                    content, _content_type = await fetch_official_image(
                        session, img_url
                    )
                except RemoteImageRefused as e:
                    if e.reason == "status":
                        logger.debug("blog_image_download_failed", status=e.status)
                    else:
                        _image_refusal_logs.log(
                            logger.info, "blog_image_refused", reason=e.reason
                        )
                    # Never leave a None slot: blog.json would break
                    # _rewrite_local_images' img.get() calls.
                    results[idx] = {"original_url": img_url, "local_path": None}
                    if e.reason == "status" and _transient_status(e.status):
                        results[idx] = _photo_gap(img_url)
                    return
                await self._atomic_write(local_path, content)
                results[idx] = {
                    "original_url": img_url,
                    "local_path": f"./images/{local_name}",
                }

            try:
                if semaphore:
                    async with semaphore:
                        await _fetch_image()
                else:
                    await _fetch_image()
            except _RequestsEnded:
                results[idx] = _photo_not_asked(img_url)
            except Exception as e:
                logger.warning("blog_image_download_error", error_type=type(e).__name__)
                # A malformed URL (aiohttp.InvalidURL) is final.
                results[idx] = (
                    {"original_url": img_url, "local_path": None}
                    if isinstance(e, aiohttp.InvalidURL)
                    else _photo_gap(img_url)
                )
            if (
                positions is None
                and _is_gap(results[idx])
                and await asyncio.to_thread(local_path.is_file)
            ):
                logger.info("blog_image_kept")
                results[idx] = {
                    "original_url": img_url,
                    "local_path": f"./images/{local_name}",
                }

        await asyncio.gather(
            *[download_image(i, url) for i, url in enumerate(image_urls)]
        )
        return results

    # =========================================================================
    # Combined sync (for convenience)
    # =========================================================================

    async def sync_full_backup(
        self,
        service: str,
        progress_callback=None,
        cancel_event: Optional[threading.Event] = None,
        *,
        automatic: bool = False,
    ):
        """
        Full backup mode: Stage 1 + Stage 2.
        Sync metadata then download all content + images.

        ``automatic``: nobody asked for it (it follows a message sync or the
        start of the app). Within ``AUTO_CHECK_PAUSE`` of the last such backup
        of the service it does nothing and returns ``{"held": True}``, unless
        the last listing run did not finish.

        A failed stage 1 ends the backup, except when only the member list came
        back empty, refused or unreadable (``no_members``): the posts already in
        the index are then still backed up, and the result has
        ``members_unread: True``.
        Both stages share one request budget (:class:`_BlogRun`); once it is
        spent, or while the site is stood down, the backup ends.
        """
        if not _is_blog_supported(service):
            logger.info("Skipping full blog backup (not supported)", service=service)
            return {}
        t0 = time.monotonic()
        index_path = self.get_blog_index_path(service)
        if automatic and await asyncio.to_thread(
            _checked_recently, service, index_path
        ):
            logger.info("blog_check_held", service=service)
            return {"held": True}
        run = await self._begin_run(service)
        if run.ended:
            await run.finish(completed=False)
            return {"sync_failed": True}
        if automatic and not await asyncio.to_thread(
            _note_auto_check, service, index_path
        ):
            await run.finish(completed=False)
            return {"sync_failed": True}
        # Stage 1: Metadata sync
        if progress_callback:
            await progress_callback("Stage 1: Syncing blog metadata...")
        stage1 = await self.sync_blog_metadata(
            service, progress_callback, cancel_event=cancel_event, run=run
        )
        if isinstance(stage1, dict) and stage1.get("sync_failed"):
            if run.ended or stage1.get("sync_failed_reason") != "no_members":
                logger.warning(
                    "blog_backup_aborted",
                    service=service,
                    reason="stand_down" if run.ended else "sync_failed",
                )
                await run.finish(completed=False)
                return {"sync_failed": True}
            logger.info(
                "blog_backup_from_stored_index", service=service, reason="no_members"
            )
        logger.info(
            "blog_stage1_complete",
            service=service,
            elapsed=f"{time.monotonic() - t0:.1f}s",
        )

        if cancel_event and cancel_event.is_set():
            logger.info("Blog backup cancelled after Stage 1", service=service)
            return {"cancelled": True}

        # Stage 2: Content download
        t1 = time.monotonic()
        if progress_callback:
            await progress_callback("Stage 2: Downloading blog content...")
        stats = await self.download_blog_content(
            service,
            download_images=True,
            progress_callback=progress_callback,
            cancel_event=cancel_event,
            run=run,
        )
        await run.finish(
            completed=not _is_stopped(cancel_event)
            and not (isinstance(stage1, dict) and stage1.get("sync_failed"))
        )

        logger.info(
            "blog_backup_complete",
            service=service,
            stage2_elapsed=f"{time.monotonic() - t1:.1f}s",
            total_elapsed=f"{time.monotonic() - t0:.1f}s",
            **{k: v for k, v in stats.items() if k != "cancelled"},
        )
        if isinstance(stage1, dict) and stage1.get("sync_failed"):
            return {**stats, "members_unread": True}
        return stats

    # =========================================================================
    # Query operations
    # =========================================================================

    async def get_recent_posts(
        self, service: str, limit: int = 20, member_ids: Optional[List[str]] = None
    ) -> List[dict]:
        """
        Get recent posts across all members, sorted by date descending.

        Args:
            service: Service name.
            limit: Maximum number of posts to return (default 20, max 100).
            member_ids: If provided, only return posts from these members.

        Returns:
            List of recent posts with member info attached.
        """
        index = await self.load_blog_index(service)
        all_posts = []
        seen_ids: set[str] = set()  # Dedupe by blog ID (handles corrupted indices)

        for member_id, member_data in index.get("members", {}).items():
            # Skip if filtering and member not in list
            if member_ids and member_id not in member_ids:
                continue
            # Skip members whose blogs are all removed
            if member_data.get("blogs_removed"):
                continue

            member_name = member_data.get("name", "")
            for blog in _readable_blogs(
                service, "recent", member_data.get("blogs", [])
            ):
                blog_id = blog["id"]
                # Skip individually removed blogs
                if blog.get("removed"):
                    continue
                # Skip duplicates (same blog appearing under multiple members)
                if blog_id in seen_ids:
                    continue
                seen_ids.add(blog_id)

                all_posts.append(
                    {
                        "id": blog_id,
                        "title": _text(blog.get("title")),
                        "published_at": blog["published_at"],
                        "url": _text(blog.get("url")),
                        "thumbnail": _thumbnail(blog.get("thumbnail")),
                        "date_only": blog.get("date_only") is True,
                        "member_id": member_id,
                        "member_name": member_name,
                    }
                )

        # Sort by date descending, take limit
        all_posts.sort(key=_post_order, reverse=True)
        return all_posts[:limit]

    async def get_blog_list(self, service: str, member_id: str) -> dict:
        """Get blog list for a member from index."""
        index = await self.load_blog_index(service)
        member_data = index.get("members", {}).get(member_id, {})

        blogs = _readable_blogs(service, "list", member_data.get("blogs", []))
        base = self.get_blogs_base_path(service)
        member_name = member_data.get("name", "")

        def _with_cached() -> list[dict]:
            # One existence check per blog: in a worker thread, off the event loop.
            out: list[dict] = []
            rejected = 0
            for blog in blogs:
                try:
                    folder = _blog_folder(
                        base, member_name, blog["id"], blog_date(blog["published_at"])
                    )
                    cached = self._is_blog_cached(folder)
                except UnsafePath:
                    cached = False
                    rejected += 1
                out.append(
                    {
                        **blog,
                        "title": _text(blog.get("title")),
                        "url": _text(blog.get("url")),
                        "thumbnail": _thumbnail(blog.get("thumbnail")),
                        "date_only": blog.get("date_only") is True,
                        "cached": cached,
                    }
                )
            if rejected:
                logger.warning(
                    "blog_path_rejected", service=service, where="list", count=rejected
                )
            return out

        listed = await asyncio.to_thread(_with_cached)
        return {
            "member_id": member_id,
            "member_name": member_data.get("name", ""),
            "blogs": sorted(listed, key=_post_order, reverse=True),
        }

    def _rewrite_local_images(
        self, content: dict, cache_path: Path, service: str, blog_id: str
    ) -> dict:
        """Rewrite image URLs in blog content to use local API when cached on disk.

        For each image with a local_path that exists on disk, replaces the
        external URL in both the images array and the HTML content with
        /api/blogs/image?service=...&blog_id=...&filename=... so the frontend
        serves images from disk instead of hitting external servers.
        """
        from urllib.parse import quote

        images = content.get("images", [])
        html = content.get("content", {}).get("html", "")

        for img in images:
            local_rel = img.get("local_path")
            original_url = img.get("original_url")
            if not local_rel or not original_url:
                continue

            # local_path is like "./images/img_0.jpg" — resolve against cache_path
            local_abs = (cache_path / local_rel).resolve()
            if not local_abs.exists():
                continue

            filename = local_abs.name  # e.g. "img_0.jpg"
            api_url = (
                f"/api/blogs/image"
                f"?service={quote(service)}"
                f"&blog_id={quote(blog_id)}"
                f"&filename={quote(filename)}"
            )

            # Replace in HTML
            html = html.replace(original_url, api_url)
            # Update image entry to point to local API
            img["local_url"] = api_url

        content["content"]["html"] = html
        return content

    async def get_blog_content(self, service: str, blog_id: str) -> dict:
        """
        Get full blog content. Fetches on-demand if not cached, or if the
        cached file is damaged; a post fetched here is then queued for the
        search index. A cached post opens as it is; photos it lacks for a
        passing reason are asked for once more in the background, whatever a
        backup's limits or a stand-down say (``_queue_photo_repair``).

        Nothing is stored when the post itself could not be fetched. Raises:

        - a plain ``ValueError`` for an unknown service, for a post that is not in
          the index (or whose row there cannot be read, or while the index cannot
          be opened), and on Nogizaka also for a post that is in the index but
          that her list on the site does not have;
        - ``UnsafePath`` (a ``ValueError``) when the post's folder name would not
          be safe;
        - ``BlogDetailError`` (a ``ValueError``) when the post's page, on Nogizaka
          a page of her list, answered with a status other than 200, 404 and
          410 or could not be read; it may work later;
        - ``BlogGoneError`` when that page answered 404 or 410;
        - ``aiohttp.ClientError`` or ``TimeoutError`` when the network failed (a
          certificate error, ``aiohttp.ClientConnectorCertificateError``, is a
          ``ValueError`` too);
        - ``OSError`` when the stored post cannot be read or the fetched one
          cannot be written.

        A photo that cannot be fetched or written raises nothing: the post is
        stored with a gap in its place.
        """
        validate_service(service)
        group = get_service_enum(service)

        # Find blog in index to get member info
        index = await self.load_blog_index(service)
        found = _find_blog(service, "content", index, blog_id)
        if found is None:
            raise ValueError(f"Blog {blog_id} not found in index")
        found_member_id, member_data, blog_meta = found
        member_name = member_data.get("name", "")

        # Check cache
        date = blog_date(blog_meta["published_at"])
        try:
            cache_path = self.get_blog_cache_path(service, member_name, blog_id, date)
        except UnsafePath as e:
            # Before any fetch or write (security audit 2026-11-13).
            logger.warning(
                "blog_path_rejected", service=service, where="content", reason=e.reason
            )
            raise
        cache_file = cache_path / "blog.json"

        item = BlogDownloadItem(
            blog_id=blog_meta["id"],
            member_id=found_member_id,
            member_name=member_name,
            title=_text(blog_meta.get("title")),
            published_at=blog_meta["published_at"],
            url=_text(blog_meta.get("url")),
            cache_path=cache_path,
            service=service,
            row=blog_meta,
        )

        cached = await asyncio.to_thread(_load_cached_blog, cache_path, service)
        if cached is not None:
            if blog_meta.get("details_due") is True:
                item.details = _stored_details(blog_meta, cached)
                await self._save_details(item)
            if {**blog_meta, **item.details}.get("date_only") is True:
                cached.setdefault("meta", {})["date_only"] = True
            if _owed_images(cached):
                self._queue_photo_repair(item)
            return self._rewrite_local_images(cached, cache_path, service, blog_id)

        # Fetch on-demand — delegate to _download_single_blog (single code path)
        run = await self._begin_run(service, by_user=True)
        connector = aiohttp.TCPConnector(limit=6)
        async with aiohttp.ClientSession(connector=connector) as session:
            scraper = get_scraper(group, run.session(session))
            await self._download_single_blog(
                run.session(session, photos=True),
                scraper,
                item,
                download_images=True,
            )
        await run.finish()
        await self._save_details(item)
        _queue_search_index(service)

        # Read back the cached content we just wrote
        async with aiofiles.open(cache_file, "r", encoding="utf-8") as f:
            content = cast(Dict[Any, Any], json.loads(await f.read()))
        return self._rewrite_local_images(content, cache_path, service, blog_id)

    async def _save_details(self, item: BlogDownloadItem) -> None:
        """Store what an opened post added to its index row (``item.details``)."""
        if not item.details or item.service is None:
            return
        row = {"id": item.blog_id, **item.details}
        member = {"name": item.member_name, "blogs": [row]}
        try:
            await self.save_blog_index(
                item.service, {"members": {item.member_id: member}}
            )
        except OSError as e:  # the post itself is stored and opens
            logger.warning(
                "blog_details_not_stored",
                service=item.service,
                error_type=type(e).__name__,
            )

    async def _complete_rows(self, service: str, index: dict) -> None:
        """:func:`_complete_from_disk`, stored at once: the run may be stopped."""
        base = self.get_blogs_base_path(service)
        count = await asyncio.to_thread(_complete_from_disk, base, index)
        if not count:
            return
        logger.info("blog_rows_completed", service=service, count=count)
        try:
            await self.save_blog_index(service, index)
        except OSError as e:  # the next run does it again
            logger.warning(
                "blog_details_not_stored", service=service, error_type=type(e).__name__
            )

    # =========================================================================
    # Cache management
    # =========================================================================

    async def get_cache_size(self, service: str) -> int:
        """Get total cache size in bytes for a service.

        Walks the tree with ``os.scandir``: on Windows each entry's size comes
        from the directory listing, so the walk needs no per-file ``stat`` call
        (``Path.rglob`` + ``is_file`` + ``stat`` opened every file and was ~6x
        slower on a full archive). Symlinks are not followed. Runs in an executor.
        """
        base_path = self.get_blogs_base_path(service)
        if not base_path.exists():
            return 0

        def _walk() -> tuple[int, int]:
            total = files = 0
            pending = [str(base_path)]
            while pending:
                with os.scandir(pending.pop()) as entries:
                    for entry in entries:
                        if entry.is_dir(follow_symlinks=False):
                            pending.append(entry.path)
                        elif entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                            files += 1
            return total, files

        started = time.monotonic()
        loop = asyncio.get_running_loop()
        total, files = await loop.run_in_executor(None, _walk)
        logger.debug(
            "blog_cache_size_scanned",
            service=service,
            files=files,
            duration_ms=round((time.monotonic() - started) * 1000),
        )
        return total

    async def get_cache_stats(self, service: str) -> dict:
        """Get blog counts for a service: total, available, cached, removed, pending.

        Counts come from the index plus one ``blog.json`` existence check per
        available blog. The on-disk size is not included (it needs a walk of the
        whole tree); ``get_cache_size`` reports it.
        """
        index = await self.load_blog_index(service)

        members = index.get("members", {})
        readable = {
            mid: _readable_blogs(service, "stats", m.get("blogs", []))
            for mid, m in members.items()
        }

        total_blogs = 0
        removed_count = 0
        for mid, m in members.items():
            blogs = readable[mid]
            total_blogs += len(blogs)
            if m.get("blogs_removed"):
                removed_count += len(blogs)
            else:
                removed_count += sum(1 for b in blogs if b.get("removed"))

        base = self.get_blogs_base_path(service)

        def _count_cached() -> int:
            # Thousands of synchronous existence checks: in a worker thread so
            # the event loop keeps serving media and polls meanwhile.
            count = 0
            rejected = 0
            for mid, member_data in members.items():
                if member_data.get("blogs_removed"):
                    continue
                member_name = member_data.get("name", "")
                for blog in readable[mid]:
                    if blog.get("removed"):
                        continue
                    date = blog_date(blog["published_at"])
                    try:
                        folder = _blog_folder(base, member_name, blog["id"], date)
                    except UnsafePath:
                        rejected += 1
                        continue
                    if self._is_blog_cached(folder):
                        count += 1
            if rejected:
                logger.warning(
                    "blog_path_rejected", service=service, where="stats", count=rejected
                )
            return count

        cached_count = await asyncio.to_thread(_count_cached)

        available_blogs = total_blogs - removed_count
        return {
            "total_blogs": total_blogs,
            "available_blogs": available_blogs,
            "cached_blogs": cached_count,
            "removed_blogs": removed_count,
            "pending_download": available_blogs - cached_count,
            "last_sync": index.get("last_sync"),
            "last_download": index.get("last_download"),
        }

    # =========================================================================
    # One-time check for older posts
    # =========================================================================

    async def check_lists(
        self, service: str, cancel_event: Optional[threading.Event] = None
    ) -> None:
        """Read each member's list once to its end and add the posts it lacks.

        Earlier versions could stop after five list pages and leave no trace of
        it. Members are taken from :func:`lists_to_check`, one request at a time
        with ``LIST_CHECK_PAUSE_S`` between two, through the same gate as every
        run. Nothing is removed, and a hidden post the list names is shown again
        (:func:`_show_if_due`). Only list pages are read, never a post's page: a
        post is stored with what the list says, and its page adds the rest when a
        backup or the user fetches it (:func:`_found_details`).

        Where it stands is stored under the member's ``LIST_CHECK_KEY`` after
        every page, so a check that was cut off goes on at the next page and a
        finished one never runs again. The index is written once before the first
        request: when it cannot be, nothing is sent. When a later write fails, or
        the site answers 429 or 503, the check waits ``LIST_CHECK_HOLD``.
        """
        if not _is_blog_supported(service):
            return
        index_path = self.get_blog_index_path(service)
        if _is_ahead(_list_check_holds.get(str(index_path)), LIST_CHECK_HOLD):
            return
        index = await self.load_blog_index(service)
        due = lists_to_check(index)
        if not due:
            return
        run = await self._begin_run(service)
        if run.ended:
            return
        try:
            await self._check_due_lists(service, run, index, due, cancel_event)
        except Exception as e:
            logger.warning(
                "blog_list_check_failed", service=service, error_type=type(e).__name__
            )
            await asyncio.to_thread(_hold_list_check, service, index_path, "failed")
        else:
            if run.pushed_back:
                await asyncio.to_thread(
                    _hold_list_check, service, index_path, "pushed_back"
                )

    async def _check_due_lists(
        self,
        service: str,
        run: _BlogRun,
        index: dict,
        due: list[str],
        cancel_event: Optional[threading.Event],
    ) -> None:
        """The requests of :meth:`check_lists`. Raises ``OSError`` when the index
        cannot be written."""
        begun = datetime.now(timezone.utc).isoformat()
        await _finish_write(
            _set_index_value,
            service,
            self.get_blog_index_path(service),
            LIST_CHECK_AFTER_KEY,
            lambda: begun,
        )
        counts = {"pages": 0, "added": 0, "shown_again": 0}
        done = 0
        logger.info("blog_list_check_started", service=service, members=len(due))
        async with aiohttp.ClientSession(
            connector=aiohttp.TCPConnector(limit=1)
        ) as client:
            slow = _SlowSession(run.session(client), lambda: _is_stopped(cancel_event))
            scraper = get_scraper(get_service_enum(service), cast(Any, slow))
            for member_id in due:
                if run.ended or _is_stopped(cancel_event):
                    break
                done += await self._check_list(
                    service,
                    scraper,
                    slow,
                    run,
                    member_id,
                    index["members"][member_id],
                    counts,
                    cancel_event,
                )
        await run.finish(completed=False)
        logger.info(
            "blog_list_check_ended",
            service=service,
            members=done,
            left=len(due) - done,
            stopped=run.ended or _is_stopped(cancel_event),
            **counts,
        )

    async def _check_list(
        self,
        service: str,
        scraper: Any,
        slow: _SlowSession,
        run: _BlogRun,
        member_id: str,
        row: dict,
        counts: dict[str, int],
        cancel_event: Optional[threading.Event],
    ) -> bool:
        """:meth:`check_lists` for one member; whether her list is through.

        The list ends at a page that is gone, is empty or repeats the page before
        it. As a page that could not be parsed looks the same, that counts only
        when the same page does so a second time; until then, as after a failed
        page, the member waits ``HISTORY_RETRY_PAUSES``.
        """
        check: dict[str, Any] = dict(row[LIST_CHECK_KEY])
        name = _text(row.get("name"))

        async def save(listed: list[dict]) -> None:
            added, shown = await _finish_write(
                _store_list_check,
                service,
                self.get_blog_index_path(service),
                member_id,
                name,
                check,
                listed,
            )
            counts["added"] += added
            counts["shown_again"] += shown

        while not run.ended and not _is_stopped(cancel_event):
            page = _count(check.get("page"))
            if page >= MAX_PAGES_SAFETY_CAP:
                logger.warning("blog_list_check_cap_reached", service=service)
                check = {"done": True}
                await save([])
                return True
            entries: list[Any] = []
            failed = False
            asked = _RequestLog()
            slow.first_page = page
            pages = scraper.get_blogs_metadata(member_id, max_pages=1, member_name=name)
            try:
                with _watch_requests() as asked:
                    async for entry in pages:
                        entries.append(entry)
            except _RequestsEnded:
                break
            except Exception as e:
                failed = True
                logger.info(
                    "blog_list_check_page_failed",
                    service=service,
                    page=page,
                    **_failure_codes(e),
                )
            finally:
                slow.first_page = 0
                await _close_pages(pages)
            if asked.skipped or asked.unreached or run.ended:
                break  # it says nothing about the page: read it again later
            counts["pages"] += 1

            failed = (failed or asked.failed) and not asked.gone
            ended = not failed and (not entries or entries[0].id == check.get("first"))
            if ended and page and check.get("end") == page:
                check = {"done": True}
                await save([])
                return True
            if failed or ended:
                check["failures"] = _count(check.get("failures")) + 1
                check["tried_at"] = datetime.now(timezone.utc).isoformat()
                if ended:
                    check["end"] = page
                logger.info(
                    "blog_list_check_put_off",
                    service=service,
                    page=page,
                    reason="page_failed" if failed else "list_ended",
                    failures=check["failures"],
                )
                await save([])
                return False

            # No request and no wait between here and the save.
            listed: list[dict] = []
            for entry in entries:
                if not is_safe_id(entry.id):
                    continue
                date = _stored_date(entry.published_at)
                thumb = _thumbnail(entry.images[0]) if entry.images else None
                listed.append(
                    {
                        "id": entry.id,
                        "title": _text(entry.title),
                        "published_at": date,
                        "url": _text(entry.url),
                        "thumbnail": thumb,
                        **_listed_marks(service, date, thumb),
                    }
                )
            check = {"done": False, "page": page + 1, "first": entries[0].id}
            await save(listed)
            if counts["pages"] % LIST_CHECK_LOG_EVERY == 0:
                logger.info("blog_list_check_progress", service=service, **counts)
        return False

    async def clear_cache(self, service: str):
        """Clear all cached blog content for a service, keeping index.json.

        SD-BE-SVC-08: index.json holds ``removed``/``blogs_removed`` flags and
        metadata for blogs that no longer exist on the official site (graduated
        members) — unrecoverable by re-scraping. The previous implementation read
        the index into memory, then ``rmtree``'d the tree; if ``rmtree`` raised
        partway (a file briefly locked by AV/the Search indexer — the exact
        Windows failure the retry helpers exist for) the function unwound with the
        index already deleted and its only copy trapped in the raised exception.

        Instead: move index.json *out* of the tree first (atomic rename to a
        sibling), delete the tree, then move it back. Meanwhile ``load_blog_index``
        reads the copy, a save waits for the write lock held here, and a copy left
        behind by a crash is put back by the next load, save or clear. A damaged
        index is rebuilt from the posts first, and copies of damaged ones
        (``quarantine``) are kept. Also refuse to clear while a backup is actively
        writing under the tree; a stopped backup is given ``CLEAR_WAIT_S`` to end
        first.
        """
        # Don't yank the tree out from under an in-flight backup writer.
        manager = get_blog_backup_manager()
        busy = manager.is_running(service)
        if not busy:
            drained = await asyncio.to_thread(
                manager.wait_drained, service, CLEAR_WAIT_S
            )
            # It may have been started again during the wait.
            busy = not drained or manager.is_running(service)
        if busy:
            logger.warning("blog_cache_clear_refused", service=service, reason="backup")
            raise RuntimeError(
                f"Cannot clear blog cache for {service} while a backup is running"
            )

        base_path = self.get_blogs_base_path(service)
        index_path = self.get_blog_index_path(service)

        def _clear() -> None:
            with _index_write_lock(service):
                _restore_stranded_index(service, index_path)
                if not base_path.exists():
                    return
                # A damaged index is rebuilt from the posts: before they go.
                _current_index(service, index_path)
                # Set index.json aside via an atomic rename so it survives
                # rmtree regardless of where rmtree might fail.
                stash_path = _index_stash_path(index_path)
                # The copies of damaged indexes survive in the same way.
                kept = [
                    (path, base_path.parent / f".{base_path.name}_{path.name}")
                    for path in base_path.glob(f"{index_path.name}.corrupt-*")
                ]
                if index_path.exists():
                    kept.insert(0, (index_path, stash_path))
                for inside, outside in kept:
                    _replace_with_retry(str(inside), str(outside))
                try:
                    shutil.rmtree(base_path)
                finally:
                    # Always put the index back, even if rmtree partially failed,
                    # so the graduated-member metadata is never lost.
                    for inside, outside in kept:
                        base_path.mkdir(parents=True, exist_ok=True)
                        _replace_with_retry(str(outside), str(inside))
                    _forget_index(index_path)

        await asyncio.to_thread(_clear)


# =============================================================================
# Search index after an on-demand fetch
# =============================================================================

SEARCH_INDEX_DELAY_S = 2.0
"""Wait before indexing a post cached by reading, so several opened in a row share one pass."""

# post folder -> the running pass for the photos of a post the user opened
_photo_repairs: dict[str, asyncio.Task] = {}

# post folder -> when (epoch seconds) that pass last started
_photo_repaired_at: dict[str, float] = {}

# service -> the pass still waiting for its delay (removed when indexing starts)
_search_index_waiting: dict[str, asyncio.Task] = {}


def _queue_search_index(service: str) -> None:
    """Index ``service``'s newly cached posts for search soon, in the background.

    One pass per service waits at a time: the indexer takes every cached post
    it does not hold yet.
    """
    waiting = _search_index_waiting.get(service)
    if waiting is not None and not waiting.done():
        return
    _search_index_waiting[service] = track_background_task(
        _index_blogs_for_search(service), name="blog_search_index"
    )


async def _index_blogs_for_search(service: str) -> None:
    """Run the search service's incremental blog indexer; never raises an ``Exception``."""
    await asyncio.sleep(SEARCH_INDEX_DELAY_S)
    _search_index_waiting.pop(service, None)
    if is_shutting_down():
        logger.info("blog_search_index_skipped", service=service, reason="shutdown")
        return
    try:
        from backend.services.search_service import get_search_service

        indexed = await get_search_service().index_blogs_for_service(service)
        logger.info("blog_search_index_updated", service=service, indexed=indexed)
    except Exception as e:
        logger.warning(
            "blog_search_index_failed", service=service, error_type=type(e).__name__
        )


# =============================================================================
# Blog Backup Manager (immediate toggle support)
# =============================================================================

STOP_POLL_S = 0.2
"""How often a running backup's stop signal is looked at."""

STOP_GRACE_S = 5.0
"""How long a stopped backup may finish by itself before its requests are cancelled."""

CLEAR_WAIT_S = 15.0
"""How long clearing the cache waits for a stopped backup to end."""


class BlogBackupManager:
    """Manages blog backup tasks on a dedicated background thread.

    All backup coroutines run on a separate asyncio event loop so they
    cannot starve the main uvicorn event loop (UI responsiveness).

    Public methods (start, start_list_check, stop, is_running, wait_drained,
    shutdown) are
    synchronous and thread-safe — safe to call from any thread. wait_drained
    and shutdown block, so call them off the event loop.

    A stopped run is no longer "running", but it may still be writing for a
    moment. ``_drained`` / ``_latest`` track that: the next run of the service
    waits for it, and so does ``wait_drained``.

    The one-time check for older posts (``BlogService.check_lists``) runs beside
    the backups. It never counts as running, as it only touches the index.
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._running: set[str] = set()
        # A run's cancel event -> resolved once the run writes no more files.
        self._drained: dict[threading.Event, concurrent.futures.Future[None]] = {}
        # service -> the newest run's entry (it starts after the ones before it)
        self._latest: dict[str, concurrent.futures.Future[None]] = {}
        # Cancel events of the runs the user started.
        self._user_runs: set[threading.Event] = set()
        # service -> the cancel event of its list check, until that has ended
        self._list_checks: dict[str, threading.Event] = {}
        # Services whose list check a visit to the blog page has started.
        self._visit_checks: set[str] = set()
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    def _ensure_thread(self) -> asyncio.AbstractEventLoop:
        """Start the background thread and event loop if not already running.

        Must be called with self._lock held.
        """
        if (
            self._loop is not None
            and self._thread is not None
            and self._thread.is_alive()
        ):
            return self._loop

        ready = threading.Event()
        loop_holder: list[asyncio.AbstractEventLoop] = []

        def _run():
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            loop_holder.append(loop)
            ready.set()
            loop.run_forever()
            # After run_forever returns (shutdown), clean up pending tasks
            pending = asyncio.all_tasks(loop)
            for task in pending:
                task.cancel()
            if pending:
                loop.run_until_complete(
                    asyncio.gather(*pending, return_exceptions=True)
                )
            loop.close()

        self._thread = threading.Thread(target=_run, name="blog-backup", daemon=True)
        self._thread.start()
        if not ready.wait(timeout=5):
            raise RuntimeError("Blog backup thread failed to start within 5 seconds")
        self._loop = loop_holder[0]
        return self._loop

    def start(
        self, services: list[str], *, force: bool = False, by_user: bool = False
    ) -> None:
        """Start blog backup for the given services.

        Synchronous and thread-safe. Skips services already running
        unless *force* is True. A run that was stopped or superseded
        ends before the new one begins. Without *by_user* the run is an
        automatic one, held back within ``AUTO_CHECK_PAUSE`` of the last
        unless the last listing run did not finish.
        """
        with self._lock:
            loop = self._ensure_thread()
            for service in services:
                if not force and service in self._running:
                    logger.debug(
                        "Blog backup already running, skipping", service=service
                    )
                    if by_user and service in self._cancel_events:
                        self._user_runs.add(self._cancel_events[service])
                    continue

                # Cancel any previous run for this service
                self._signal_cancel(service)

                cancel_event = threading.Event()
                self._cancel_events[service] = cancel_event
                self._running.add(service)
                if by_user:
                    self._user_runs.add(cancel_event)

                previous = self._latest.get(service)
                drained: concurrent.futures.Future[None] = concurrent.futures.Future()
                self._drained[cancel_event] = drained
                self._latest[service] = drained

                asyncio.run_coroutine_threadsafe(
                    self._run_after(
                        previous,
                        self._run_backup(service, cancel_event),
                        service,
                        cancel_event,
                    ),
                    loop,
                )

    def start_list_check(
        self,
        service: str,
        after: Optional[threading.Event] = None,
        *,
        by_visit: bool = False,
    ) -> None:
        """Start the service's one-time check for older posts, or let it go on.

        Synchronous and thread-safe; ends at once when nothing is due. Nothing
        is started while one runs, or once ``after`` (the cancel event of the
        backup it follows) is set. ``by_visit``: the blog page was opened, which
        starts it once per service until the app ends.
        """
        with self._lock:
            if service in self._list_checks or _is_stopped(after):
                return
            if by_visit:
                if service in self._visit_checks:
                    return
                self._visit_checks.add(service)
            loop = self._ensure_thread()
            cancel_event = threading.Event()
            self._list_checks[service] = cancel_event
            asyncio.run_coroutine_threadsafe(
                self._run_list_check(service, cancel_event), loop
            )

    async def _run_list_check(
        self, service: str, cancel_event: threading.Event
    ) -> None:
        try:
            await BlogService().check_lists(service, cancel_event)
        except Exception as e:
            logger.warning(
                "blog_list_check_failed", service=service, error_type=type(e).__name__
            )
        finally:
            with self._lock:
                if self._list_checks.get(service) is cancel_event:
                    self._list_checks.pop(service)

    async def _run_after(
        self,
        previous: Optional[concurrent.futures.Future[None]],
        run: Coroutine[Any, Any, Any],
        service: str,
        cancel_event: threading.Event,
    ) -> None:
        """Run ``run`` once the service's ``previous`` run writes no more."""
        try:
            if previous is not None and not previous.done():
                logger.info("blog_backup_waiting_for_previous", service=service)
                # Shielded: cancelling this wait must not cancel the entry.
                await asyncio.shield(asyncio.wrap_future(previous))
                if cancel_event.is_set():
                    logger.info(
                        "blog_backup_skipped", service=service, reason="stopped"
                    )
                    return
            await run
        finally:
            run.close()  # no-op unless it never started
            self._mark_drained(cancel_event)

    def _mark_drained(self, cancel_event: threading.Event) -> None:
        """This run writes no more files. Safe to call twice."""
        with self._lock:
            drained = self._drained.pop(cancel_event, None)
            self._user_runs.discard(cancel_event)
        if drained is not None and not drained.done():
            drained.set_result(None)

    def wait_drained(self, service: str, timeout: float) -> bool:
        """Wait until no run of ``service`` can still write files. Blocking.

        ``False`` when that takes longer than ``timeout`` seconds.
        """
        with self._lock:
            latest = self._latest.get(service)
        if latest is None:
            return True
        done, _ = concurrent.futures.wait([latest], timeout=timeout)
        return bool(done)

    def stop(self, services: list[str] | None = None) -> None:
        """Stop blog backup for the given services (or all).

        Synchronous and thread-safe. Returns at once: the run fetches no
        further post, and what is in flight ends or is abandoned within about
        ``STOP_GRACE_S`` (``wait_drained`` waits for that). A list check stops
        before its next request and goes on after a later backup.
        """
        with self._lock:
            targets = services or list(self._running)
            stopped = [s for s in targets if s in self._running]
            for service in targets:
                self._signal_cancel(service)
                self._running.discard(service)
            for service, event in self._list_checks.items():
                if not services or service in services:
                    event.set()
        logger.info("blog_backup_stop_requested", services=stopped)

    def is_running(self, service: str) -> bool:
        """Thread-safe check whether a service backup is active."""
        with self._lock:
            return service in self._running

    def running_services(self) -> list[str]:
        """Thread-safe snapshot of all running service IDs."""
        with self._lock:
            return list(self._running)

    def shutdown(self) -> None:
        """Stop all backups and shut down the background thread.

        I1: ``join(timeout=5)`` is a bounded wait for safety (a hung backup
        coroutine must not deadlock app shutdown forever), but a timeout is
        not the same as confirmed-dead. If the thread is still alive after
        the join, log loudly (ERROR) rather than silently returning as if
        the writer were drained -- that's exactly the "no write after
        release" guarantee this hook exists to uphold.
        """
        with self._lock:
            targets = list(self._running)
            for service in targets:
                self._signal_cancel(service)
                self._running.discard(service)
            for event in self._list_checks.values():
                event.set()
            loop = self._loop
            thread = self._thread
            self._loop = None
            self._thread = None
        if loop is not None:
            loop.call_soon_threadsafe(loop.stop)
        if thread is not None:
            thread.join(timeout=5)
            if thread.is_alive():
                logger.error(
                    "blog_backup_thread_join_timed_out; worker may still be "
                    "writing; shutting down anyway to avoid deadlock"
                )
        # A run cancelled before its first step never marks itself drained; the
        # next run must not wait for it.
        with self._lock:
            self._drained.clear()
            self._latest.clear()
            self._user_runs.clear()
            self._list_checks.clear()

    async def stop_async(self) -> None:
        """Shutdown-barrier hook: stop every backup and join the worker
        thread, returning only once it can no longer write.

        Named distinctly from ``stop(services=...)`` above (selective,
        synchronous, cancel-only) — this is the awaitable, stop-everything
        hook the app-shutdown write barrier registers. ``shutdown()`` is
        synchronous and blocks on ``Thread.join`` (bounded, 5s) — run it off
        the event loop via ``asyncio.to_thread`` so the barrier can await it
        without stalling the loop. Idempotent: safe to call with nothing
        running or after a prior ``shutdown()``.
        """
        await asyncio.to_thread(self.shutdown)

    def _signal_cancel(self, service: str) -> None:
        """Signal cancellation for a service. Must hold self._lock."""
        event = self._cancel_events.pop(service, None)
        if event is not None:
            event.set()

    def _deregister_own(self, service: str, cancel_event: threading.Event) -> None:
        """Remove this run's bookkeeping only if it is still the current run.

        A superseding ``start(force=True)`` replaces ``_cancel_events[service]``
        with a fresh event; this run must not clobber the newer run's
        registration.  Identity of the cancel-event is the per-run token: only
        deregister when the currently-registered event is still our own.
        A deregistered run asks the thumbnail pre-generation worker for a
        pass over the service (``media_pregen.request_safely``; thread-safe).
        """
        with self._lock:
            mine = self._cancel_events.get(service) is cancel_event
            if mine:
                self._cancel_events.pop(service, None)
                self._running.discard(service)
        if mine:
            # Thumbnails for the blog images (and a pass once idle); never raises.
            from backend.services import media_pregen

            media_pregen.request_safely(service)

    async def _run_backup(self, service: str, cancel_event: threading.Event):
        """Run full backup for one service with cancellation support."""
        if not _is_blog_supported(service):
            logger.info(f"Skipping blog backup for {service} (not supported)")
            self._deregister_own(service, cancel_event)
            return

        try:
            from backend.services import first_sync

            # Every trigger comes through here; a backup would make a missing
            # output folder again.
            if await first_sync.saved_folder_missing():
                logger.info(
                    "blog_backup_skipped", service=service, reason="folder_missing"
                )
                return
            logger.info(f"Standalone blog backup started for {service}")
            result = await self._sync_until_stopped(service, cancel_event)
            outcome = result if isinstance(result, dict) else {}
            if outcome.get("held"):
                return  # nothing was read: nothing to index, no list check either
            # The one-time check follows only a backup that has read the member
            # list; after a failed one the site gets no further requests.
            failed = next(
                (k for k in ("sync_failed", "members_unread") if outcome.get(k)), None
            )
            if failed is not None:
                logger.info(
                    "blog_list_check_not_started", service=service, reason=failed
                )
            elif lists_to_check(await BlogService().load_blog_index(service)):
                self.start_list_check(service, after=cancel_event)
            if cancel_event.is_set():
                logger.info("blog_backup_stopped", service=service)
            else:
                logger.info(f"Standalone blog backup finished for {service}")
            # Indexing below only reads the files; nobody has to wait for it.
            self._mark_drained(cancel_event)

            # Index blogs for search now that blog.json files exist on disk
            try:
                from backend.services.search_service import get_search_service

                search_svc = get_search_service()
                indexed = await search_svc.index_blogs_for_service(service)
                logger.info(
                    "Blog search index updated after backup",
                    service=service,
                    indexed=indexed,
                )
            except Exception as e:
                logger.warning(
                    "blog_search_index_failed",
                    service=service,
                    error_type=type(e).__name__,
                )
        except asyncio.CancelledError:
            logger.info(f"Standalone blog backup cancelled for {service}")
        except Exception as e:
            logger.error(
                "blog_backup_failed", service=service, error_type=type(e).__name__
            )
        finally:
            self._deregister_own(service, cancel_event)

    async def _sync_until_stopped(
        self, service: str, cancel_event: threading.Event
    ) -> Any:
        """The result of ``sync_full_backup``; once stopped, it ends within
        ``STOP_GRACE_S``.

        The backup reads the event itself and normally ends on its own. A
        request still open after the grace (a slow page, a long list walk) is
        cancelled, which raises ``CancelledError`` here.
        """
        with self._lock:
            automatic = cancel_event not in self._user_runs
        run = asyncio.ensure_future(
            BlogService().sync_full_backup(
                service, cancel_event=cancel_event, automatic=automatic
            )
        )
        try:
            while not run.done() and not cancel_event.is_set():
                await asyncio.wait({run}, timeout=STOP_POLL_S)
            if not run.done():
                await asyncio.wait({run}, timeout=STOP_GRACE_S)
            if not run.done():
                logger.info("blog_backup_abandoned", service=service)
                run.cancel()
            return await run
        finally:
            if not run.done():
                run.cancel()
                await asyncio.wait({run})


# =============================================================================
# Blog photo gallery (media pipeline 0.5.0, M7)
# =============================================================================
#
# Building blocks shared by ``gallery_images`` (the API) and the
# pre-generation worker's blog phase (``media_pregen``), which runs them one
# step at a time on its background-priority thread with pause checks between
# steps. All of them are blocking: never call them on the event loop.

GALLERY_MEMO_MAX = 32
"""Cached member listings kept at most (oldest dropped first). Whole-service listings are never memoised."""

_GALLERY_IMAGE_NAME = re.compile(
    r"^img_[0-9]+(?:"
    + "|".join(re.escape(ext) for ext in sorted(_BLOG_IMAGE_EXTS))
    + r")\Z",
    re.IGNORECASE,
)
"""A cached blog image the photo gallery lists: ``img_<n>`` plus a picture extension
(``_BLOG_IMAGE_EXTS``, any case). ``GET /api/blogs/image`` accepts any
``img_<n>.<ext>`` and serves a file without a picture extension only as an
attachment (``passive_media``); the gallery leaves such files out (security
audit 2026-11-13). A persisted listing row with another name is malformed, so
the blog is read again."""

GallerySignature = tuple[str, int, int, int]
"""``(base, index mtime_ns, cached blog.json count, gallery version)``: unchanged means the listing is unchanged."""


@dataclass
class _MemoEntry:
    signature: GallerySignature
    images: list[dict]
    skipped: int


# (service, member_id) -> the last listing of that member
_gallery_memo: "OrderedDict[tuple[str, str], _MemoEntry]" = OrderedDict()
_gallery_memo_lock = threading.Lock()
# Bumped for every service by a write of unknown service; per service otherwise.
_gallery_version_all = 0
_gallery_versions: dict[str, int] = {}


def reset_gallery_memo_for_tests() -> None:
    with _gallery_memo_lock:
        _gallery_memo.clear()


def invalidate_gallery(service: Optional[str] = None) -> None:
    """A blog's files changed (``blog.json`` or its images were written): its listings are stale.

    A cheap bump of ``service``'s gallery version (every service's when it is
    ``None``), which is part of every gallery signature, so neither the memo
    nor the worker's "unchanged" skip relies on the index being saved. Other
    services' listings stay valid (N3). It also drops the worker's persisted
    blog signature of the service (``media_pregen.forget_blog_signatures``).
    """
    global _gallery_version_all
    with _gallery_memo_lock:
        if service is None:
            _gallery_version_all += 1
        else:
            _gallery_versions[service] = _gallery_versions.get(service, 0) + 1
    # The pre-generation worker's persisted "unchanged" signature is stale
    # too (it outlives this in-memory version). Cheap; never raises.
    from backend.services import media_pregen

    media_pregen.forget_blog_signatures(service)


def gallery_version(service: Optional[str] = None) -> int:
    """``service``'s gallery version, bumped by :func:`invalidate_gallery`.

    It only grows. ``None`` gives the sum over every service, which moves on
    any write.
    """
    with _gallery_memo_lock:
        if service is None:
            return _gallery_version_all + sum(_gallery_versions.values())
        return _gallery_version_all + _gallery_versions.get(service, 0)


def _read_gallery_index(path: Path) -> Any:
    """The parsed blog ``index.json`` (raises on a missing or broken file)."""
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _read_blog_json(path: Path) -> dict:
    """A cached ``blog.json`` as a dict (raises ``ValueError`` when it is not one)."""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError("blog.json is not an object")
    return data


_FAT_MTIME_STEP_NS = 2_000_000_000
"""FAT stores mtimes in 2 s steps: a bump smaller than this could round back."""


def _bump_folder_mtime(folder: Path) -> None:
    """Move ``folder``'s mtime forward (to now, and at least one FAT step). Blocking.

    Called after every blog write, so ``gallery_member_listing`` reads the
    blog again on any filesystem. Never raises; a failure is logged with its
    error type only (no path).
    """
    try:
        old = folder.stat().st_mtime_ns
        new = max(time.time_ns(), old + _FAT_MTIME_STEP_NS)
        os.utime(folder, ns=(new, new))
    except OSError as e:
        logger.warning("blog_folder_touch_failed", error_type=type(e).__name__)


@dataclass(frozen=True)
class GalleryMember:
    """One member of the index: her folder name and her well-formed blog entries."""

    folder: str
    blogs: list[dict]


@dataclass(frozen=True)
class GalleryIndex:
    """The blog index of a service, read once: the blogs ``base``, its mtime and members."""

    base: Path
    mtime_ns: int
    members: list[GalleryMember]


@dataclass(frozen=True)
class CachedBlog:
    """A blog with a non-empty ``blog.json``: its index entry and folder."""

    blog: dict
    folder: Path


@dataclass(frozen=True)
class LocalImage:
    """One image of a cached blog whose file exists (``folder / "images" / name``)."""

    blog: dict
    folder: Path
    image_index: int
    name: str

    @property
    def path(self) -> Path:
        return self.folder / "images" / self.name


def gallery_index(
    service: str, member_id: Optional[str] = None, output_dir: Optional[Path] = None
) -> Optional[GalleryIndex]:
    """Read the service's blog index once; ``None`` when there is none (or it is broken).

    The blogs base is ``output_dir`` (default: the configured output dir,
    resolved once here) / the service folder / ``blogs``. Keeps ``member_id``
    only (every member when ``None``). Members and blogs whose folder name is
    not a plain path segment or whose blog id is not a safe id (the rules
    ``_blog_folder`` writes by), or whose entry is malformed, are left out.
    Blocking.
    """
    root = output_dir if output_dir is not None else get_output_dir()
    base = root / get_service_display_name(service) / "blogs"
    index_path = base / "index.json"
    try:
        mtime_ns = index_path.stat().st_mtime_ns
        index = _read_gallery_index(index_path)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as e:
        logger.warning(
            "blog_gallery_index_unreadable",
            service=service,
            error_type=type(e).__name__,
        )
        return None
    found = index.get("members") if isinstance(index, dict) else None
    members: dict = found if isinstance(found, dict) else {}
    chosen = (
        list(members.values())
        if member_id is None
        else [members[member_id]]
        if member_id in members
        else []
    )
    out: list[GalleryMember] = []
    for member in chosen:
        if not isinstance(member, dict):
            continue
        name, blogs = member.get("name", ""), member.get("blogs", [])
        if not isinstance(name, str) or not isinstance(blogs, list):
            continue  # a malformed member: skip her, keep the others
        folder = member_folder_name(name)
        if not plain_segment(folder):
            continue
        valid = [
            b
            for b in blogs
            if isinstance(b, dict)
            and is_safe_id(b.get("id"))
            and isinstance(b.get("published_at"), str)
            and plain_segment(blog_folder_name(b["published_at"], b["id"]))
        ]
        out.append(GalleryMember(folder, valid))
    return GalleryIndex(base, mtime_ns, out)


def gallery_member_blogs(base: Path, member: GalleryMember) -> list[CachedBlog]:
    """The member's cached blogs: one listing of her folder, then one stat per blog folder present.

    A blog counts when its ``blog.json`` is non-empty (``_is_blog_cached``),
    so an interrupted download that is later completed changes the count.
    Blocking.
    """
    folder = base / member.folder
    try:
        with os.scandir(folder) as it:
            present = {e.name for e in it if e.is_dir()}
    except OSError:  # no folder yet (nothing downloaded), or unreadable
        return []
    out: list[CachedBlog] = []
    for blog in member.blogs:
        name = blog_folder_name(blog["published_at"], blog["id"])
        if name not in present:
            continue
        try:
            if (folder / name / "blog.json").stat().st_size > 0:
                out.append(CachedBlog(blog, folder / name))
        except OSError:
            continue
    return out


def gallery_newest_first(cached: list[CachedBlog]) -> list[CachedBlog]:
    """``cached`` newest first (:func:`_post_order`: parsed dates, so mixed UTC
    offsets order right, then ids)."""
    return sorted(cached, key=lambda c: _post_order(c.blog), reverse=True)


def gallery_local_images(
    service: str, cached: list[CachedBlog]
) -> tuple[list[LocalImage], int]:
    """Read each cached blog's ``blog.json``; its images whose file exists, and the skip count.

    An unreadable ``blog.json`` is skipped (``blog_gallery_skip``, codes
    only). A file name must be a picture name (``_GALLERY_IMAGE_NAME``), so a
    hostile ``local_path`` never leaves the blog's ``images`` folder and a
    stored non-picture is never listed. Blocking.
    """
    found: list[LocalImage] = []
    skipped = 0
    for c in cached:
        listed = _blog_images(service, c.folder)
        if listed is None:
            skipped += 1
            continue
        found += [LocalImage(c.blog, c.folder, idx, name) for idx, name in listed]
    return found, skipped


def _blog_images(service: str, folder: Path) -> Optional[list[list]]:
    """``[[image_index, name]]`` of one cached blog's images whose file exists. Blocking.

    ``None`` when its ``blog.json`` is unreadable (``blog_gallery_skip``,
    codes only). A file name must be a picture name (``_GALLERY_IMAGE_NAME``).
    """
    try:
        content = _read_blog_json(folder / "blog.json")
    except (OSError, ValueError) as e:
        logger.warning(
            "blog_gallery_skip",
            service=service,
            reason="unreadable",
            error_type=type(e).__name__,
        )
        return None
    images = content.get("images")
    if not isinstance(images, list):
        return []
    out: list[list] = []
    for idx, img in enumerate(images):
        local = img.get("local_path") if isinstance(img, dict) else None
        if not isinstance(local, str):
            continue
        name = Path(local).name
        if _GALLERY_IMAGE_NAME.match(name) and (folder / "images" / name).is_file():
            out.append([idx, name])
    return out


GALLERY_STORE_PREFIX = "blog_gallery:"
"""``media_meta`` key-value prefix of the persisted gallery listings (N2)."""


def _store_key(folder: Path) -> str:
    """The persisted listing's key of a member folder: a hash, never the path."""
    digest = hashlib.sha256(str(folder).encode("utf-8")).hexdigest()[:16]
    return GALLERY_STORE_PREFIX + digest


def _entry_mtime(entry: os.DirEntry) -> Optional[int]:
    """A listed folder's ``mtime_ns`` (from the listing itself on Windows), or ``None``."""
    try:
        return entry.stat(follow_symlinks=False).st_mtime_ns
    except OSError:
        return None


def _load_store(key: str) -> tuple[dict[str, list], bool]:
    """The persisted ``{blog folder: [mtime_ns, [[image_index, name]]]}`` and whether it was bad."""
    from backend.services import media_meta

    raw = media_meta.kv_get_prefix(key).get(key)
    if raw is None:
        return {}, False
    try:
        data = json.loads(raw)
        blogs = data["blogs"]
        if data.get("v") != 1 or not isinstance(blogs, dict):
            raise ValueError
        ok = {
            name: rec
            for name, rec in blogs.items()
            if isinstance(rec, list)
            and len(rec) == 2
            and isinstance(rec[0], int)
            and isinstance(rec[1], list)
            and all(
                isinstance(i, list)
                and len(i) == 2
                and isinstance(i[0], int)
                and isinstance(i[1], str)
                and _GALLERY_IMAGE_NAME.match(i[1])
                for i in rec[1]
            )
        }
    except (ValueError, TypeError, KeyError):
        return {}, True
    return ok, len(ok) != len(blogs)


def gallery_member_listing(
    service: str, base: Path, member: GalleryMember
) -> tuple[list[CachedBlog], dict[Path, list[list]], int, dict[str, int]]:
    """The member's cached blogs and their local images, from a persisted listing (N2).

    Returns ``(cached, images by blog folder, skipped, counts)``. One listing of
    her folder gives every blog folder's mtime; a blog whose folder mtime
    equals the one stored with its images (``media_meta`` key-value store,
    :data:`GALLERY_STORE_PREFIX`) is taken from the store without opening
    anything. Every blog write replaces ``blog.json`` inside its folder (a
    temp file renamed into place, after its images) and then moves the
    folder's mtime forward explicitly (``_bump_folder_mtime``: now, and at
    least one 2 s FAT step), because FAT/exFAT do not move a folder's mtime
    when its entries change. So a new or rewritten blog is read again on any
    filesystem; others are not.
    Otherwise the blog is read as before (``blog.json`` stat and read, one
    ``is_file`` per image) and stored when its folder mtime is known and its
    ``blog.json`` was readable. Trade-off: an image file deleted by hand
    without a blog write stays listed until the blog changes (its tile falls
    back to the placeholder). The store holds blog folder names, image
    indexes and file names only (no path, no title). ``counts``: ``reused``,
    ``read``, ``store_bad`` (1 when the stored listing was unreadable or had
    malformed rows, which are read again). Blocking.
    """
    from backend.services import media_meta

    folder = base / member.folder
    counts = {"reused": 0, "read": 0, "store_bad": 0}
    try:
        with os.scandir(folder) as it:
            present = {e.name: _entry_mtime(e) for e in it if e.is_dir()}
    except OSError:  # no folder yet (nothing downloaded), or unreadable
        return [], {}, 0, counts
    key = _store_key(folder)
    stored, bad = _load_store(key)
    counts["store_bad"] = int(bad)
    keep: dict[str, list] = {}
    cached: list[CachedBlog] = []
    images: dict[Path, list[list]] = {}
    skipped = 0
    for blog in member.blogs:
        name = blog_folder_name(blog["published_at"], blog["id"])
        if name not in present:
            continue
        path = folder / name
        mtime = present[name]
        rec = stored.get(name)
        if mtime is not None and rec is not None and rec[0] == mtime:
            cached.append(CachedBlog(blog, path))
            images[path] = rec[1]
            keep[name] = rec
            counts["reused"] += 1
            continue
        try:
            if (path / "blog.json").stat().st_size <= 0:
                continue
        except OSError:
            continue
        cached.append(CachedBlog(blog, path))
        counts["read"] += 1
        listed = _blog_images(service, path)
        if listed is None:
            skipped += 1
            images[path] = []
            continue
        images[path] = listed
        if mtime is not None:
            keep[name] = [mtime, listed]
    if keep != stored or bad:
        media_meta.kv_set(key, json.dumps({"v": 1, "blogs": keep}, ensure_ascii=False))
    return cached, images, skipped, counts


def gallery_signature(
    index: GalleryIndex, cached_count: int, version: int
) -> GallerySignature:
    """The listing's signature: unchanged index, cached count and version mean an unchanged listing."""
    return (str(index.base), index.mtime_ns, cached_count, version)


def _gallery_entry(service: str, image: LocalImage) -> dict:
    """The API entry of one image (``media_url`` for thumbnails, ``src`` for the viewer)."""
    from urllib.parse import quote

    from backend.services.archive_urls import media_url

    blog = image.blog
    return {
        "blog_id": blog["id"],
        "published_at": blog["published_at"],
        "title": blog.get("title", ""),
        "image_index": image.image_index,
        **({"date_only": True} if blog.get("date_only") is True else {}),
        "media_url": media_url(
            service,
            [
                "blogs",
                image.folder.parent.name,
                image.folder.name,
                "images",
                image.name,
            ],
        ),
        "src": (
            f"/api/blogs/image?service={quote(service)}"
            f"&blog_id={quote(blog['id'])}&filename={quote(image.name)}"
        ),
    }


def _gallery_scan(
    service: str, member_id: Optional[str]
) -> tuple[list[dict], dict[str, Any]]:
    """The gallery listing and its summary counts. Blocking: run it in a thread.

    One index read, then per member one folder listing and the persisted
    listing (:func:`gallery_member_listing`: only new or rewritten blogs open
    their ``blog.json``); the entries are built unless the member's signature
    (:func:`gallery_signature`) matches the memo. Only member listings are
    memoised.
    """
    # before any read: a write meanwhile makes the next call miss
    version = gallery_version(service)
    index = gallery_index(service, member_id)
    if index is None:
        return [], {"blogs": 0, "images": 0, "skipped": 0, "memo": "none"}
    cached: list[CachedBlog] = []
    listed: dict[Path, list[list]] = {}
    skipped = 0
    store = {"reused": 0, "read": 0, "store_bad": 0}
    for m in index.members:
        c, imgs, sk, n = gallery_member_listing(service, index.base, m)
        cached += c
        listed.update(imgs)
        skipped += sk
        for k, v in n.items():
            store[k] += v
    signature = gallery_signature(index, len(cached), version)
    counts: dict[str, Any] = {"blogs": len(cached), **store}
    if member_id is not None:
        with _gallery_memo_lock:
            hit = _gallery_memo.get((service, member_id))
            if hit is not None and hit.signature == signature:
                _gallery_memo.move_to_end((service, member_id))
                return hit.images, {
                    **counts,
                    "images": len(hit.images),
                    "skipped": hit.skipped,
                    "memo": "hit",
                }
    # Newest first (a stable sort), then the image order inside a blog.
    found = [
        LocalImage(c.blog, c.folder, idx, name)
        for c in gallery_newest_first(cached)
        for idx, name in listed[c.folder]
    ]
    images = [_gallery_entry(service, i) for i in found]
    if member_id is not None:
        with _gallery_memo_lock:
            _gallery_memo[(service, member_id)] = _MemoEntry(signature, images, skipped)
            _gallery_memo.move_to_end((service, member_id))
            while len(_gallery_memo) > GALLERY_MEMO_MAX:
                _gallery_memo.popitem(last=False)
    return images, {
        **counts,
        "images": len(images),
        "skipped": skipped,
        "memo": "miss" if member_id is not None else "off",
    }


async def gallery_images(service: str, member_id: Optional[str] = None) -> list[dict]:
    """Every locally cached image of a member's blogs (every member's when ``None``).

    One entry per image whose file exists: ``{blog_id, published_at, title,
    image_index, media_url, src}``, and ``date_only: True`` when only the day of
    ``published_at`` is known; newest ``published_at`` first (parsed, so
    mixed offsets order right), then ``image_index``. ``media_url`` is the
    media-route URL of the file (for ``/api/content/thumb`` and
    ``/api/media/meta``); ``src`` is the ``/api/blogs/image`` URL the viewer
    shows. One worker-thread pass (:func:`_gallery_scan`): the index read
    once, one folder listing per member, then the ``blog.json`` reads of new
    or rewritten blogs only (the rest come from the persisted listing,
    :func:`gallery_member_listing`, so a cold start after a reboot does not
    open every blog), memoised per ``(service, member_id)`` on
    :func:`gallery_signature` (whole-service listings are not memoised). An
    unreadable ``blog.json`` is skipped (``blog_gallery_skip``). Logs one
    ``blog_gallery`` summary (counts only, with ``reused`` / ``read`` /
    ``store_bad`` from the persisted listing).
    The returned list is shared with the memo: do not mutate it. Raises
    ``ValueError`` for an unknown service.
    """
    validate_service(service)
    start = time.perf_counter()
    images, counts = await asyncio.to_thread(_gallery_scan, service, member_id)
    logger.info(
        "blog_gallery",
        service=service,
        elapsed_ms=round((time.perf_counter() - start) * 1000),
        **counts,
    )
    return images


async def blog_backup_enabled() -> bool:
    """The global "full blog backup" setting (``blogs_full_backup``)."""
    from backend.services.settings_store import load_config

    return bool((await load_config()).get("blogs_full_backup"))


_blog_backup_manager: BlogBackupManager | None = None
_blog_backup_manager_lock = threading.Lock()


def get_blog_backup_manager() -> BlogBackupManager:
    """Thread-safe singleton access."""
    global _blog_backup_manager
    if _blog_backup_manager is None:
        with _blog_backup_manager_lock:
            if _blog_backup_manager is None:
                _blog_backup_manager = BlogBackupManager()
    return _blog_backup_manager
