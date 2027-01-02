"""The trail: a second, small record of log events, much narrower than debug.log.

debug.log holds free text, paths and ids. The trail holds, for each event at INFO and
above (:data:`TRAIL_LEVEL`), the time (UTC), the level, the logger, the event name and
the fields that pass these rules. A field whose key is in :data:`_DROPPED_KEYS` or ends
in one of :data:`_DROPPED_SUFFIXES` (keys that name a path, a person, a room, a country
or an id) is dropped with its value. Under :data:`_SERVICE_KEYS` only one of the app's
own service identifiers passes. Under any other key, booleans, integers and short
code-like strings with a letter in them pass. Everything else is replaced by its type,
with the length when it has one, such as ``<str:57>``.

The rules look at the form, not at the meaning, so these can still pass:

* an event name that has the form of a lower-case code (``synced_34``), also when it
  was put together at run time;
* a field's own name, when a caller builds the key from a value;
* as a value under any other key that is not dropped: an integer, a short Latin word,
  such as a name, or any other short code-like string with a letter in it, such as a
  file name or joined ids (``34_58.jpg``, ``g34_m58``).

An excerpt must therefore go through the scrubber (``report.attachment_scrubber``)
before it is shown or sent. It does not remove ids, so the excerpt must not rely on it
for that.

One JSON object per line, at most :data:`MAX_LINES` lines, in ``report_trail.log``
in the app's log folder. ``log_excerpt.trail_lines`` reads the file.

A log call only builds its line in memory. A short-lived thread writes the waiting
lines together, :data:`FLUSH_DELAY_S` after the first of them, so no log call waits
for the disk; ``flush`` and ``close`` write what is waiting at once.
"""

from __future__ import annotations

import contextlib
import json
import logging
import re
import sys
import threading
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from types import FrameType
from typing import Any, Optional

import structlog

from backend.services.service_utils import get_all_services

logger = structlog.get_logger(__name__)

TRAIL_FILE = "report_trail.log"
TRAIL_LEVEL = logging.INFO
"""The lowest level kept. DEBUG events would fill the file within seconds of a busy
sync, and logging skips the handler for them, so they cost nothing here."""
MAX_LINES = 400
LINES_AFTER_TRIM = 300
"""A full file is cut to its newest lines, fewer than the maximum, so that it is
not rewritten for every event after that."""
FLUSH_DELAY_S = 1.0
MAX_FIELDS = 30
MAX_EVENT_CHARS = 80

_CODE = re.compile(r"[A-Za-z0-9_.-]{1,40}")
_LETTER = re.compile(r"[A-Za-z]")
_LOGGER_NAME = re.compile(r"[A-Za-z0-9_.-]{1,80}")
_EVENT_CHARS = re.compile(r"[A-Za-z0-9_. -]{1,80}")
_EVENT_CODE = re.compile(r"[a-z0-9]+(?:[_.-][a-z0-9]+)+")
_LONG_RUN = re.compile(r"[A-Za-z0-9]{16,}")
_CAMEL_STEP = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")
_KEY_SEPARATORS = re.compile(r"[_.-]")

_DROPPED_KEYS = frozenset(
    {
        "path",
        "file",
        "filename",
        "dir",
        "folder",
        "name",
        "nickname",
        "id",
        "member",
        "person",
        "oshi",
        "member_id",
        "group_id",
        "message_id",
        "blog_id",
        "user",
        "url",
        "key",
        "state_key",
        "api_key",
        "username",
        "userid",
        "filepath",
        "hostname",
        "host",
        "email",
        "mail",
        "gid",
        "mid",
        "uid",
        "group",
        "room",
        "title",
        "query",
        "keyword",
        "text",
        "caption",
        # The SDK logs exception texts, folder names and names of files under these.
        "error",
        "old",
        "new",
        "kept_as",
        # Where the person's connection is.
        "country",
    }
)
_DROPPED_SUFFIXES = (
    *("_path", "_paths", "_file", "_files", "_dir", "_dirs", "_folder"),
    *("_name", "_names", "_user", "_url", "_urls"),
    *("_id", "_ids", "_key", "_keys"),
)
# ``service`` can be a folder's name or what a page asked for. ``site`` (the SDK's blog
# readers) holds three of the same identifiers.
_SERVICE_KEYS = frozenset({"service", "new_service", "site"})
_SERVICES = frozenset(get_all_services())
# Written on their own, or added by the logging set-up to every event.
_STANDARD_KEYS = frozenset({"event", "level", "logger", "timestamp"})

_SIZED = (str, bytes, dict, list, tuple, set, frozenset)
_LOGGING_PACKAGES = ("logging", "structlog")

# Every read and write of a trail file, whichever handler makes it.
_FILE_LOCK = threading.Lock()


def _marker(value: Any) -> str:
    """The value's type, with its length for text, bytes and plain containers."""
    kind = type(value).__name__
    if not _CODE.fullmatch(kind):
        kind = "object"
    if isinstance(value, _SIZED):
        return f"<{kind}:{len(value)}>"
    return f"<{kind}>"


def _looks_like_a_token(text: str) -> bool:
    """A run of 16 or more letters and digits, hyphens ignored, with a digit in it."""
    runs = _LONG_RUN.findall(text.replace("-", ""))
    return any(any(char.isdigit() for char in run) for run in runs)


def _safe_value(value: Any) -> bool | int | str:
    """A boolean, an integer of less than 64 bits or a code-like string as is, else a
    marker.

    Code-like: 1 to 40 ASCII letters, digits, ``_``, ``.`` and ``-`` with at least
    one letter, and no token in it (:func:`_looks_like_a_token`). Digits with
    separators only (``34_58``, a date) could be ids and become a marker. A short
    Latin word is code-like, whatever it means.
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value.bit_length() < 64:
        return int(value)
    if isinstance(value, str) and not _looks_like_a_token(value):
        code = _CODE.fullmatch(value)
        if code and _LETTER.search(value):
            return code.group()
    return _marker(value)


def _joined(key: str) -> str:
    """The key in lower case without ``_``, ``-`` and ``.`` (``memberId``, ``MEMBERID``
    and ``member_id_`` are all ``memberid``)."""
    return _KEY_SEPARATORS.sub("", key.lower())


_DROPPED_JOINED = frozenset(_joined(key) for key in _DROPPED_KEYS)
_SERVICE_JOINED = frozenset(_joined(key) for key in _SERVICE_KEYS)


def _safe_field(key: str, value: Any) -> bool | int | str:
    """The value as the trail holds it under this key, which is not a dropped one.

    Under :data:`_SERVICE_KEYS`, compared as :func:`_joined` gives them, one of
    :data:`_SERVICES` as is and anything else as a marker; under every other key
    :func:`_safe_value`.
    """
    if _joined(key) in _SERVICE_JOINED:
        known = isinstance(value, str) and value in _SERVICES
        return str(value) if known else _marker(value)
    return _safe_value(value)


def _is_dropped(key: Any) -> bool:
    """Whether a field goes with its key: the key is not code-like, or it is one of
    :data:`_DROPPED_KEYS` or ends in one of :data:`_DROPPED_SUFFIXES`.

    A listed key is found however its words are joined (:func:`_joined`). An ending
    is found in any letter case after ``_``, ``-``, ``.`` or a camelCase step
    (``cache_path``, ``Cache-Path``, ``cachePath``), not inside one run of letters
    (``cachepath``).
    """
    if not isinstance(key, str) or not _CODE.fullmatch(key):
        return True
    if _joined(key) in _DROPPED_JOINED:
        return True
    parts = _KEY_SEPARATORS.sub("_", _CAMEL_STEP.sub("_", key)).lower()
    return parts.endswith(_DROPPED_SUFFIXES)


def _is_constant_of_the_caller(text: str) -> bool:
    """Whether ``text`` is a literal in the function that made the log call.

    A name put together at run time is not one. A handler runs in the calling
    thread, so that function is the first one on the stack outside logging.
    """
    frame: Optional[FrameType] = sys._getframe(1)
    while frame is not None:
        module = str(frame.f_globals.get("__name__", ""))
        if module != __name__ and module.split(".")[0] not in _LOGGING_PACKAGES:
            return text in frame.f_code.co_consts
        frame = frame.f_back
    return False


def _safe_event(event: Any) -> str:
    """The event name when it passes, else a marker.

    Only a name of at most :data:`MAX_EVENT_CHARS` ASCII letters, digits, ``_``,
    ``.``, ``-`` and spaces with no token in it can pass. A lower-case code of
    several parts (``sync_started``) passes on its form, also when it was put
    together at run time. Anything else could be a sentence with a name in it, so
    it passes only as a literal of the calling function.
    """
    if (
        not isinstance(event, str)
        or len(event) > MAX_EVENT_CHARS
        or not _EVENT_CHARS.fullmatch(event)
        or _looks_like_a_token(event)
    ):
        return _marker(event)
    if _EVENT_CODE.fullmatch(event) or _is_constant_of_the_caller(event):
        return event
    return _marker(event)


def _trail_line(record: logging.LogRecord) -> str:
    """The record as one line of the trail.

    A structlog event arrives as a dict in ``record.msg``. For any other record
    only the message template is looked at, never its arguments.
    """
    message: Any = record.msg
    fields: dict[str, bool | int | str] = {}
    if isinstance(message, dict):
        event = message.get("event")
        for key, value in message.items():
            if key in _STANDARD_KEYS or _is_dropped(key):
                continue
            if len(fields) == MAX_FIELDS:
                break
            fields[key] = _safe_field(key, value)
    else:
        event = message
    level = record.levelname.lower()
    name = record.name
    return json.dumps(
        {
            "time": datetime.fromtimestamp(record.created, timezone.utc).isoformat(
                timespec="milliseconds"
            ),
            "level": level if _CODE.fullmatch(level) else _marker(level),
            "logger": name if _LOGGER_NAME.fullmatch(name) else _marker(name),
            "event": _safe_event(event),
            "fields": fields,
        }
    )


def _write_lines(path: Path, lines: list[str]) -> None:
    """Add ``lines`` to the file; one that would grow over :data:`MAX_LINES` is
    replaced by its newest :data:`LINES_AFTER_TRIM`.

    A last line that a crash left unfinished is dropped. The folder is never
    created: a missing one is an ``OSError``. The caller holds ``_FILE_LOCK``.
    """
    try:
        with path.open("r", encoding="utf-8", errors="replace", newline="\n") as f:
            present = f.read().split("\n")
    except FileNotFoundError:
        present = [""]
    unfinished = present.pop()
    if not unfinished and len(present) + len(lines) <= MAX_LINES:
        with path.open("a", encoding="utf-8", newline="\n") as f:
            f.write("".join(f"{line}\n" for line in lines))
        return
    newest = [*present, *lines][-LINES_AFTER_TRIM:]
    replacement = path.with_name(f"{path.name}.tmp")
    with replacement.open("w", encoding="utf-8", newline="\n") as f:
        f.write("".join(f"{line}\n" for line in newest))
    replacement.replace(path)


class TrailHandler(logging.Handler):
    """Writes events at INFO and above (:data:`TRAIL_LEVEL`) to the trail; never
    raises into a log call.

    A failure is logged through the normal log, each kind once per handler, and
    this module's own lines are left out of the trail. Lines that could not be
    written wait in memory, the newest :data:`MAX_LINES` of them, and are tried
    again with the next event. No file stays open between writes.
    """

    def __init__(self, path: Path) -> None:
        super().__init__(level=TRAIL_LEVEL)
        self.path = path
        self._waiting: deque[str] = deque(maxlen=MAX_LINES)
        self._write_planned = False
        self._warned: set[str] = set()
        # Reentrant: a finaliser that runs while it is held may log too.
        self._state = threading.RLock()

    def emit(self, record: logging.LogRecord) -> None:
        if record.name == __name__:
            return
        try:
            line = _trail_line(record)
            with self._state:
                self._waiting.append(line)
                plan = not self._write_planned
                self._write_planned = True
            if plan:
                self._plan_write()
        except Exception as e:
            self._warn_once("report_trail_event_failed", e)

    def _plan_write(self) -> None:
        timer = threading.Timer(FLUSH_DELAY_S, self._planned_write)
        timer.daemon = True
        timer.name = "report_trail"
        try:
            timer.start()
        except RuntimeError:  # no new thread, as at interpreter exit
            with self._state:
                self._write_planned = False
            raise

    def _planned_write(self) -> None:
        with self._state:
            self._write_planned = False
        self.flush()

    def flush(self) -> None:
        """Write the waiting lines now, in the calling thread."""
        try:
            with _FILE_LOCK:
                with self._state:
                    lines = list(self._waiting)
                    self._waiting.clear()
                if not lines:
                    return
                try:
                    _write_lines(self.path, lines)
                except Exception:
                    with self._state:
                        # The bound drops from the old end.
                        self._waiting = deque(
                            [*lines, *self._waiting], maxlen=MAX_LINES
                        )
                    raise
        except Exception as e:
            self._warn_once("report_trail_write_failed", e)

    def close(self) -> None:
        self.flush()
        super().close()

    def _warn_once(self, event: str, error: Exception) -> None:
        with self._state:
            if event in self._warned:
                return
            self._warned.add(event)
        with contextlib.suppress(Exception):
            logger.warning(event, error_type=type(error).__name__)


def attach_trail(log_dir: Path) -> None:
    """Give the root logger one :class:`TrailHandler` for ``log_dir``; one that is
    there already is closed and replaced."""
    root = logging.getLogger()
    for handler in root.handlers[:]:
        if isinstance(handler, TrailHandler):
            root.removeHandler(handler)
            handler.close()
    root.addHandler(TrailHandler(log_dir / TRAIL_FILE))
