"""Set aside files that exist but cannot be read.

One rule for every caller: an unreadable file is never treated as empty and never
overwritten. It is moved out of the way with :func:`set_aside`, the caller goes on
with defaults, and the kind is remembered for this run so the UI can say one quiet
line about it (:func:`set_aside_kinds`). A caller whose outcome differs from "moved
aside" says so with its own kind (:func:`remember`, :func:`forget`).
"""

import re
import sys
import threading
import time
from collections.abc import Callable, Collection
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from typing import Optional, TypeVar

import structlog

from backend.services.usage_notes import flags as usage_flags

logger = structlog.get_logger(__name__)

T = TypeVar("T")

# SQLite looks for these beside a database file of the same name, so a set-aside
# database can have them too (see app_state.py); they are removed with their copy.
SQLITE_SIDECARS = ("-wal", "-shm")

_HELD_TRIES = 3

_lock = threading.Lock()
# Kinds to tell the user about since the process started, in the order they happened.
_kinds: list[str] = []


def set_aside(
    path: Path,
    *,
    kind: str,
    keep: Optional[int] = 5,
    spare: Collection[str] = (),
    before_move: Optional[Callable[[Path], None]] = None,
) -> Optional[Path]:
    """Move an unreadable file out of the way so nothing overwrites it.

    Renames it to ``<name>.corrupt-<UTC %Y%m%dT%H%M%SZ>`` beside the original (a
    counter is added if that name is taken), keeps at most ``keep`` such copies of
    that file (oldest removed, never the one just made or one named in ``spare``;
    with ``keep=None`` none is removed),
    remembers a notice of ``kind``, and logs ``file_set_aside`` (kind, kept count; never the path).
    Returns the new path, or None when the file could not be moved; the caller then
    must not write to ``path``. ``before_move`` is called with the new path just before
    the rename (to note on disk what is about to happen); an ``OSError`` it raises stops
    the move, and it must not call :func:`set_aside`, :func:`remember` or
    :func:`forget`. Blocking: call it in a worker thread, or at start-up before the
    event loop serves requests.
    """
    with _lock:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        base = f"{path.name}.corrupt-{stamp}"
        try:
            target = path.with_name(base)
            counter = 1
            while target.exists():
                counter += 1
                target = path.with_name(f"{base}-{counter}")
            if before_move is not None:
                before_move(target)
            _rename(path, target)
        except OSError as e:
            logger.error(
                "file_set_aside_failed", kind=kind, error_type=type(e).__name__
            )
            return None
        if kind not in _kinds:
            _kinds.append(kind)
        kept = _prune(path, target, keep, kind, spare)
    logger.warning("file_set_aside", kind=kind, kept=kept)
    if kind != "settings":  # settings_store reports its own as unreadable settings
        usage_flags.problem("file_recovered")
    return target


def set_aside_kinds() -> list[str]:
    """The kinds remembered since the process started and not forgotten, oldest first."""
    with _lock:
        return list(_kinds)


def remember(kind: str) -> None:
    """Add ``kind`` to :func:`set_aside_kinds` (once)."""
    with _lock:
        if kind not in _kinds:
            _kinds.append(kind)


def forget(kind: str) -> None:
    """Remove ``kind`` from :func:`set_aside_kinds`, if it is there."""
    with _lock:
        if kind in _kinds:
            _kinds.remove(kind)


def retry_held(step: Callable[[], T]) -> T:
    """Run one file operation, a few times on Windows while it raises ``PermissionError``:
    antivirus or the indexer may hold a file for a moment. Blocking."""
    for attempt in range(_HELD_TRIES):
        try:
            return step()
        except PermissionError:
            if attempt == _HELD_TRIES - 1 or sys.platform != "win32":
                raise
            time.sleep(0.05 * (attempt + 1))
    raise AssertionError("unreachable")  # pragma: no cover


def _rename(source: Path, target: Path) -> None:
    retry_held(partial(source.rename, target))


def _prune(
    path: Path, newest: Path, keep: Optional[int], kind: str, spare: Collection[str]
) -> int:
    """Remove the oldest copies of ``path`` beyond ``keep``; return how many remain.

    ``newest`` and those named in ``spare`` always stay, and with ``keep=None`` every
    copy does. A copy that cannot be removed is left and counted.
    """
    pattern = re.compile(
        re.escape(path.name) + r"\.corrupt-(\d{8}T\d{6}Z)(?:-(\d+))?\Z"
    )
    older: list[tuple[str, int, Path]] = []
    try:
        for entry in path.parent.iterdir():
            match = pattern.match(entry.name)
            if match and entry.name != newest.name:
                older.append((match[1], int(match[2] or 1), entry))
    except OSError as e:
        logger.warning(
            "file_set_aside_prune_failed", kind=kind, error_type=type(e).__name__
        )
        return 1
    older.sort()
    kept = len(older) + 1
    if keep is None:
        return kept
    removable = [entry for entry in older if entry[2].name not in spare]
    for _, _, copy in removable[: max(0, kept - max(1, keep))]:
        try:
            copy.unlink()
            kept -= 1
            for suffix in SQLITE_SIDECARS:
                copy.with_name(copy.name + suffix).unlink(missing_ok=True)
        except OSError as e:
            logger.warning(
                "file_set_aside_prune_failed", kind=kind, error_type=type(e).__name__
            )
    return kept
