"""The one reader of log text for a bug report.

The log files hold free text, paths and ids. :func:`error_entries`,
:func:`trail_lines`, :func:`crash_tail` and :func:`build_excerpt` return only lines
that went through the ``scrub`` function they were given (for a report that is
``report.attachment_scrubber()``), without the text of exceptions, which can hold
anything (:func:`withhold_exception_text`). The first line of a log entry is the
exception to that: it is kept as it was logged, so an error's text that a caller put
there (a field such as ``error=...``) stays and is only scrubbed.
:func:`read_lines`, :func:`read_recent` and :func:`read_entries` return the text as it
is in the file: their callers take care of both.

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

WITHHELD = "[text withheld]"
CRASH_TOO_LONG = "[crash entry too long to include]"

# The first line ``desktop_runtime.record_crash`` writes, and the error's text.
_CRASH_HEADER = re.compile(r"^(\[\d{4}-\d{2}-\d{2}T[^\]\s]*\] Error:)(.*)$")
_TRACEBACK = re.compile(r"^(?:Exception Group )?Traceback \(most recent call last\):$")
_CHAINED = frozenset(
    {
        "During handling of the above exception, another exception occurred:",
        "The above exception was the direct cause of the following exception:",
    }
)
# The lines a ``faulthandler`` dump begins with.
_FAULT_DUMP = re.compile(
    r"^(?:Fatal Python error: |Windows fatal exception: |Timeout \("
    r"|(?:Thread|Current thread) 0x[0-9a-fA-F]+)"
)
# ``Some.Type`` or ``Some.Type: text``, the line that ends a traceback.
_EXCEPTION = re.compile(
    r"^((?:[A-Za-z_]\w*|<locals>)(?:\.(?:[A-Za-z_]\w*|<locals>))*)(:(?: .*)?)?$",
    re.ASCII,
)
_ERROR_NUMBER = re.compile(r"\[(?:WinError|Errno) -?\d+\]")
# An exception group indents its parts behind "| " and "+ ", with rules between them.
_GROUP_START = re.compile(r"^ *\+ Exception Group Traceback \(")
_GROUP_MARGIN = re.compile(r"^ *[|+] ")
_GROUP_RULE = re.compile(r"^ *\+[-+]+(?: (?:\d+|\.\.\.) -+)?$")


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


def read_recent(path: Path) -> list[str]:
    """:func:`read_lines`, but ``[]`` for a file in a format that is not known.

    That is when none of its lines matches :data:`ENTRY_START` (log lines written as
    JSON, for example): what in them is an exception's text cannot be told. It logs
    ``log_excerpt_unexpected_format`` (``source``: the file's name without its ending)
    as a warning.
    """
    lines = read_lines(path)
    if lines and not any(ENTRY_START.match(line) for line in lines):
        logger.warning("log_excerpt_unexpected_format", source=path.stem)
        return []
    return lines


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


def _without_text(label: str, text: str) -> str:
    """``label`` with the error numbers in ``text``, and a marker for the rest."""
    parts = [label, *_ERROR_NUMBER.findall(text)]
    if _ERROR_NUMBER.sub("", text).strip():
        parts.append(WITHHELD)
    return " ".join(parts)


def withhold_exception_text(
    lines: list[str], *, in_text: bool = False
) -> tuple[list[str], int]:
    """``lines`` without the text of exceptions, and how many exceptions had some.

    An exception's text can hold a message. Of the header line of a crash and of the
    line that ends a traceback, the time, the class name and any ``[WinError n]`` or
    ``[Errno n]`` stay; the rest becomes :data:`WITHHELD`. An exception's text can
    have more lines: all lines after it are left out until one that begins something
    else (a log entry, a crash header, a traceback, the line between two chained
    tracebacks, a ``faulthandler`` dump). A line that ends a traceback without having
    the form of an exception becomes :data:`WITHHELD` whole.

    Kept as they are: the first line of a log entry, also when a caller wrote an
    error's text into it (a field such as ``error=...``), the indented lines of a
    traceback (frames and their source), ``faulthandler`` dumps and other lines outside
    a traceback, except one of the form ``Some.Type: text``: an exception without a
    traceback. ``in_text`` says that the lines may begin inside an exception's text.
    """
    kept: list[str] = []
    withheld = 0
    in_traceback = in_group = blank = False

    def keep(line: str) -> None:
        nonlocal blank
        if blank:
            kept.append("")
        blank = False
        kept.append(line)

    for line in lines:
        if _GROUP_START.match(line):
            in_group = True
        margin = ""
        if in_group and (found := _GROUP_MARGIN.match(line)):
            margin = found.group()
        body = line[len(margin) :]
        header = _CRASH_HEADER.match(line)
        if header:
            label, text = header.groups()
            shown = _without_text(label, text)
            withheld += shown.endswith(WITHHELD)
            keep(shown)
            in_text, in_traceback, in_group = True, False, False
        elif ENTRY_START.match(line) or _FAULT_DUMP.match(line):
            keep(line)
            in_text = in_traceback = in_group = False
        elif (
            _TRACEBACK.match(body)
            or body in _CHAINED
            or (in_group and _GROUP_RULE.match(line))
        ):
            keep(line)
            in_text, in_traceback = False, True
        elif in_text:
            if not body.strip():
                blank = True
            elif kept and not kept[-1].endswith(WITHHELD):
                kept[-1] += f" {WITHHELD}"
                withheld += 1
        elif not body.strip() or (in_traceback and body[0].isspace()):
            keep(line)
        else:
            exception = _EXCEPTION.match(body)
            if not in_traceback and not (exception and exception.group(2)):
                keep(line)
                continue
            shown = WITHHELD
            if exception:
                name, text = exception.group(1), exception.group(2)
                shown = name if text is None else _without_text(f"{name}:", text[1:])
            withheld += shown.endswith(WITHHELD)
            keep(margin + shown)
            in_text, in_traceback = True, False
    return kept, withheld


def _log_withheld(source: str, count: int) -> None:
    if count:
        logger.info("log_excerpt_text_withheld", source=source, count=count)


def error_entries(log_dir: Path, scrub: Scrubber, *, limit: int = 60) -> list[str]:
    """The last ``limit`` entries at warning level or above, oldest first.

    Read from ``error.log``, or from ``debug.log`` when that one is missing or cannot
    be read. Of each entry the text of exceptions is withheld
    (:func:`withhold_exception_text`) and every line is scrubbed.
    """
    source = "error.log"
    entries = _read_entries(log_dir / source, _MAX_BYTES)
    if entries is None:
        source = "debug.log"
        entries = read_entries(log_dir / source)
    kept = [e for e in entries if entry_level(e) in _KEPT_LEVELS]
    shown: list[str] = []
    withheld = 0
    for entry in kept[-limit:]:
        lines, count = withhold_exception_text(entry.split("\n"))
        shown.append("\n".join(scrub(line) for line in lines))
        withheld += count
    _log_withheld(source, withheld)
    return shown


def trail_lines(log_dir: Path, scrub: Scrubber, *, limit: int = 200) -> list[str]:
    """The last ``limit`` lines of the trail (``report_trail.log``), each scrubbed.

    The trail holds no exception text; should a line have that form, its text is
    withheld (:func:`withhold_exception_text`).
    """
    lines, withheld = withhold_exception_text(read_lines(log_dir / TRAIL_FILE)[-limit:])
    _log_withheld(TRAIL_FILE, withheld)
    return [scrub(line) for line in lines]


def crash_tail(log_dir: Path, scrub: Scrubber, *, max_chars: int = 16_000) -> str:
    """The end of ``crash.log``: as many whole scrubbed lines as fit ``max_chars``.

    ``crash.log.1``, the older file, is used when ``crash.log`` has no text, is
    missing or cannot be read; ``""`` when neither has text. ``crash.log`` holds
    tracebacks with a header line, whose exception text is withheld
    (:func:`withhold_exception_text`), and the plain lines ``faulthandler`` writes.
    When the last line alone is longer than ``max_chars``, the answer is
    :data:`CRASH_TOO_LONG`, with a ``log_excerpt_crash_too_long`` warning.
    """
    for source in ("crash.log", "crash.log.1"):
        raw, cut = _read_tail(log_dir / source, _MAX_BYTES) or ([], False)
        if any(line.strip() for line in raw):
            break
    else:
        return ""
    lines, withheld = withhold_exception_text(raw, in_text=cut)
    _log_withheld(source, withheld)
    while lines and not lines[-1].strip():
        lines.pop()
    kept: list[str] = []
    room = max_chars
    for line in reversed(lines):
        scrubbed = scrub(line)
        needed = len(scrubbed) + (1 if kept else 0)  # the line end between two lines
        if needed > room:
            break
        kept.append(scrubbed)
        room -= needed
    if lines and not kept:
        logger.warning("log_excerpt_crash_too_long", source=source, max_chars=max_chars)
        return CRASH_TOO_LONG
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
