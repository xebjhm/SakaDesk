"""The one reader of log text for a bug report.

The log files hold free text, paths and ids. :func:`error_entries`,
:func:`trail_lines`, :func:`crash_tail` and :func:`build_excerpt` return only lines
that went through the ``scrub`` function they were given (for a report that is
``report.attachment_scrubber()``). :func:`read_lines` and :func:`read_entries` return
the text as it is in the file: their callers scrub it.

Every file is read from its end, a bounded number of bytes, so a large log costs no
more than a small one. All functions that take a path are blocking. An exception that
``scrub`` raises is not caught here: no excerpt is then returned.
"""

from __future__ import annotations

import os
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import structlog

from backend.services.report_trail import TRAIL_FILE

logger = structlog.get_logger(__name__)

Scrubber = Callable[[str], str]
"""Takes one line of log text and returns it without private values."""

ENTRY_START: re.Pattern[str] = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})"
)
"""A line that begins with an ISO timestamp (``2027-01-02T06:19:07.320541Z``)."""

# The level of an entry: the first word in brackets, after the timestamp if any.
_LEVEL = re.compile(r"^(?:\S+\s+)?\[([A-Za-z]+)\s*\]")
_KEPT_LEVELS = frozenset({"warning", "error", "critical"})

_MAX_BYTES = 1_000_000


@dataclass(frozen=True)
class Excerpt:
    """The log text that goes with a report; every line of it was scrubbed."""

    errors: list[str] = field(repr=False)
    trail: list[str] = field(repr=False)
    crash: str = field(repr=False)


def _read_tail(path: Path, max_bytes: int) -> Optional[tuple[list[str], bool]]:
    """The whole lines in the last ``max_bytes`` of ``path``, and whether the file
    has more before them; ``None`` when it cannot be read (see :func:`read_lines`)."""
    try:
        with path.open("rb") as f:
            size = f.seek(0, os.SEEK_END)
            start = max(0, size - max_bytes)
            f.seek(start)
            data = f.read(size - start)
    except OSError as e:
        # A file that is not there is normal: nothing was logged to it yet.
        log = logger.info if isinstance(e, FileNotFoundError) else logger.warning
        log("log_excerpt_unreadable", source=path.name, error_type=type(e).__name__)
        return None
    # Not splitlines(): it also splits at characters that can stand inside a line.
    lines = [
        line.removesuffix("\r")
        for line in data.decode("utf-8", errors="replace").split("\n")
    ]
    if not lines[-1]:  # what follows the last line end, or an empty file
        lines.pop()
    cut = start > 0
    return (lines[1:] if cut else lines), cut


def read_lines(path: Path, *, max_bytes: int = _MAX_BYTES) -> list[str]:
    """The lines in the last ``max_bytes`` of ``path``, as they are in the file and
    without their line ends.

    In a longer file the first line read is likely partial and is dropped. Bytes that
    are not UTF-8 become U+FFFD. A file that is missing or cannot be read gives ``[]``
    and one ``log_excerpt_unreadable`` line (``source``: the file's name, and
    ``error_type``), at info level when it is missing, else at warning level.
    """
    tail = _read_tail(path, max_bytes)
    return tail[0] if tail is not None else []


def _read_entries(path: Path, max_bytes: int) -> Optional[list[str]]:
    """:func:`read_entries`, but ``None`` for a file that cannot be read."""
    tail = _read_tail(path, max_bytes)
    if tail is None:
        return None
    lines, cut = tail
    groups: list[list[str]] = []
    for line in lines:
        if ENTRY_START.match(line):
            groups.append([line])
        elif groups:
            groups[-1].append(line)
        elif not cut:
            groups.append([line])
    return ["\n".join(group) for group in groups]


def read_entries(path: Path, *, max_bytes: int = _MAX_BYTES) -> list[str]:
    """The last ``max_bytes`` of ``path`` as entries, oldest first, not scrubbed.

    An entry is a line that matches :data:`ENTRY_START` and the lines after it until
    the next such line (a traceback), joined with ``\\n``. In a longer file the rest
    of an entry that began before the part that was read is dropped. In a file that
    was read whole, lines before the first timestamp are one entry. A file that is
    missing or cannot be read gives ``[]``, logged as in :func:`read_lines`.
    """
    return _read_entries(path, max_bytes) or []


def entry_level(entry: str) -> str:
    """The level of ``entry`` in lower case (``warning``); ``""`` when it names none."""
    match = _LEVEL.match(entry)
    return match.group(1).lower() if match else ""


def _scrub_lines(text: str, scrub: Scrubber) -> str:
    return "\n".join(scrub(line) for line in text.split("\n"))


def error_entries(log_dir: Path, scrub: Scrubber, *, limit: int = 60) -> list[str]:
    """The last ``limit`` entries at warning level or above, oldest first.

    Read from ``error.log``, or from ``debug.log`` when that one is missing or cannot
    be read. Each entry is scrubbed line by line.
    """
    entries = _read_entries(log_dir / "error.log", _MAX_BYTES)
    if entries is None:
        entries = read_entries(log_dir / "debug.log")
    kept = [e for e in entries if entry_level(e) in _KEPT_LEVELS]
    return [_scrub_lines(e, scrub) for e in kept[-limit:]]


def trail_lines(log_dir: Path, scrub: Scrubber, *, limit: int = 200) -> list[str]:
    """The last ``limit`` lines of the trail (``report_trail.log``), each scrubbed."""
    return [scrub(line) for line in read_lines(log_dir / TRAIL_FILE)[-limit:]]


def crash_tail(log_dir: Path, scrub: Scrubber, *, max_chars: int = 16_000) -> str:
    """The end of ``crash.log``: as many whole scrubbed lines as fit ``max_chars``.

    ``crash.log.1``, the older file, is used when ``crash.log`` has no text, is
    missing or cannot be read. ``""`` when neither has text. ``""`` also when the last
    line alone is longer than ``max_chars``, with a ``log_excerpt_crash_too_long``
    warning. ``crash.log`` holds tracebacks with a header line, and the plain lines
    ``faulthandler`` writes.
    """
    for name in ("crash.log", "crash.log.1"):
        lines = read_lines(log_dir / name)
        while lines and not lines[-1].strip():
            lines.pop()
        if lines:
            break
    else:
        return ""
    kept: list[str] = []
    room = max_chars
    for line in reversed(lines):
        scrubbed = scrub(line)
        needed = len(scrubbed) + (1 if kept else 0)  # the line end between two lines
        if needed > room:
            break
        kept.append(scrubbed)
        room -= needed
    if not kept:
        logger.warning("log_excerpt_crash_too_long", source=name, max_chars=max_chars)
    return "\n".join(reversed(kept))


def build_excerpt(log_dir: Path, scrub: Scrubber) -> Excerpt:
    """Errors, trail and last crash of ``log_dir`` with their default limits.

    Logs ``log_excerpt_built`` with the counts.
    """
    excerpt = Excerpt(
        errors=error_entries(log_dir, scrub),
        trail=trail_lines(log_dir, scrub),
        crash=crash_tail(log_dir, scrub),
    )
    logger.info(
        "log_excerpt_built",
        error_entries=len(excerpt.errors),
        trail_lines=len(excerpt.trail),
        crash_chars=len(excerpt.crash),
    )
    return excerpt
